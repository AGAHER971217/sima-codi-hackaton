// SIMA Cítricos + CoDi — Edge Function «webhook-pey»
// Recibe los avisos de pago de Pey y marca el cobro como pagado.
//
// Firma: Pey firma con Standard Webhooks (verificado 14 dic 2026 en
// pey.mx/api-codi y en la documentación pública del esquema):
//   headers: webhook-id, webhook-timestamp (Unix s),
//            webhook-signature: lista separada por espacios de "v1,<base64>"
//   firma = base64(HMAC-SHA256("{id}.{timestamp}.{cuerpoCrudo}",
//                              base64decode(secreto sin prefijo "whsec_")))
//   tolerancia de timestamp: 5 minutos. Verificar SIEMPRE sobre el cuerpo
//   crudo, nunca sobre JSON re-serializado.
//
// Despliegue:
//   supabase secrets set PEY_WEBHOOK_SECRET=whsec_...  (lo pega Agustín;
//   se muestra una sola vez al crear el webhook en portal.pey.mx)
//   supabase functions deploy webhook-pey --no-verify-jwt
//   En portal.pey.mx/developers → engrane de la API key → agregar webhook:
//   https://<proyecto>.supabase.co/functions/v1/webhook-pey
//
// TODO (verificar con el primer evento real): el OpenAPI público no documenta
// el payload del webhook (webhooks: {} en la spec v2026-10-20). El evento de
// pago QR se conoce como "codi.qr.payment_received" por referencias públicas,
// pero los nombres exactos de campos (id del QR, monto, metadata) deben
// confirmarse con el primer pago de prueba y ajustar `extraerDatosPago`.

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (req: Request) => Response | Promise<Response>): void;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function base64ABytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesABase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Comparación en tiempo constante para no filtrar la firma por timing.
function igualesSeguro(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function firmaValida(
  secreto: string,
  id: string,
  timestamp: string,
  cuerpoCrudo: string,
  headerFirma: string,
): Promise<boolean> {
  const llaveBytes = base64ABytes(secreto.replace(/^whsec_/, ""));
  const llave = await crypto.subtle.importKey(
    "raw",
    llaveBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const contenido = new TextEncoder().encode(`${id}.${timestamp}.${cuerpoCrudo}`);
  const firma = new Uint8Array(await crypto.subtle.sign("HMAC", llave, contenido));
  const esperada = bytesABase64(firma);
  // El header puede traer varias firmas "v1,..." separadas por espacio
  // (rotación de secreto): basta que una coincida.
  return headerFirma
    .split(" ")
    .map((parte) => parte.replace(/^v1,/, ""))
    .some((candidata) => igualesSeguro(candidata, esperada));
}

interface DatosPago {
  tipoEvento: string | null;
  peyQrId: string | null;
  numRef: string | null;
  ventaId: string | null;
  monto: number | null;
}

// Extracción defensiva: el payload exacto se confirma con el primer evento
// real (ver TODO arriba). Se buscan los campos en la raíz y en `data`.
function extraerDatosPago(payload: Record<string, unknown>): DatosPago {
  const data = (typeof payload.data === "object" && payload.data !== null
    ? (payload.data as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const metadata = (typeof data.metadata === "object" && data.metadata !== null
    ? (data.metadata as Record<string, unknown>)
    : typeof payload.metadata === "object" && payload.metadata !== null
    ? (payload.metadata as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  const texto = (...valores: unknown[]): string | null => {
    for (const v of valores) {
      if (typeof v === "string" && v) return v;
      if (typeof v === "number") return String(v);
    }
    return null;
  };

  const montoCrudo = data.amount ?? payload.amount;
  return {
    tipoEvento: texto(payload.type, payload.event, data.type),
    peyQrId: texto(data.codiQrId, data.qrId, payload.codiQrId, data.id),
    numRef: texto(data.numRef, payload.numRef),
    ventaId: texto(metadata.ventaId, data.ventaId),
    monto: Number.isFinite(Number(montoCrudo)) ? Number(montoCrudo) : null,
  };
}

async function supabaseRest(
  ruta: string,
  init: RequestInit,
): Promise<Response | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return null;
  try {
    return await fetch(`${url}/rest/v1/${ruta}`, {
      ...init,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const secreto = Deno.env.get("PEY_WEBHOOK_SECRET");
  if (!secreto) {
    return json({ error: "PEY_WEBHOOK_SECRET no configurado" }, 503);
  }

  const id = req.headers.get("webhook-id") ?? "";
  const timestamp = req.headers.get("webhook-timestamp") ?? "";
  const firma = req.headers.get("webhook-signature") ?? "";
  const cuerpoCrudo = await req.text();

  if (!id || !timestamp || !firma) {
    return json({ error: "Faltan headers de firma" }, 401);
  }

  const ahoraSeg = Math.floor(Date.now() / 1000);
  if (Math.abs(ahoraSeg - Number(timestamp)) > 300) {
    return json({ error: "Timestamp fuera de tolerancia (5 min)" }, 401);
  }

  if (!(await firmaValida(secreto, id, timestamp, cuerpoCrudo, firma))) {
    return json({ error: "Firma inválida" }, 401);
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(cuerpoCrudo) as Record<string, unknown>;
  } catch {
    return json({ error: "JSON inválido" }, 400);
  }

  const datos = extraerDatosPago(payload);

  // Idempotencia: webhook-id único. Si Pey reenvía, el segundo insert
  // choca con el índice único y respondemos 200 sin reprocesar.
  const registro = await supabaseRest("pey_webhook_events", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      webhook_id: id,
      tipo_evento: datos.tipoEvento,
      payload,
    }),
  });
  if (registro && registro.status === 409) {
    return json({ ok: true, duplicado: true });
  }

  // Marcar el cobro como pagado: primero por id de QR de Pey, luego por
  // numRef, luego por ventaId de metadata. Solo si sigue esperando pago,
  // para que un segundo pago del mismo QR no pise el primero.
  const filtro = datos.peyQrId
    ? `pey_qr_id=eq.${encodeURIComponent(datos.peyQrId)}`
    : datos.numRef
    ? `num_ref=eq.${encodeURIComponent(datos.numRef)}`
    : datos.ventaId
    ? `venta_id=eq.${encodeURIComponent(datos.ventaId)}`
    : null;

  if (filtro) {
    await supabaseRest(`cobros_codi?${filtro}&estado=eq.esperando_pago`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        estado: "pagado",
        pagado_en: new Date().toISOString(),
        ...(datos.monto !== null ? { monto_pagado: datos.monto } : {}),
      }),
    });
  }

  // Responder 2xx rápido: Pey reintenta si tardamos o fallamos.
  return json({ ok: true, tipoEvento: datos.tipoEvento });
});

export {};
