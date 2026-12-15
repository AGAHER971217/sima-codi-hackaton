// SIMA Cítricos + CoDi — Edge Function «crear-cobro»
// Hackatón México 2026. La llave de Pey vive SOLO como secreto de Supabase,
// nunca en el HTML público.
//
// Despliegue (cuando Agustín tenga llave + CLABE activa):
//   supabase secrets set PEY_API_KEY=...            (la pega Agustín, no va en chat)
//   supabase secrets set PEY_BANK_ACCOUNT_ID=...    (opcional; si falta, Pey usa
//                                                    la cuenta ligada a la llave)
//   supabase functions deploy crear-cobro
//
// API verificada en https://docs.pey.mx/openapi.json (CoDi API v2026-10-20,
// revisada 14 dic 2026): POST https://api.pey.mx/codi/qr, Bearer key,
// amount obligatorio, concept máx. 40, expiration 0 o >=360, numRef 1-7 dígitos,
// generateImage=true devuelve qrImage (PNG base64). Respuesta 201 {id, qrString, qrImage}.

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (req: Request) => Response | Promise<Response>): void;
};

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

interface CobroRequest {
  amount?: unknown;
  concept?: unknown;
  citrico?: unknown;
  kilos?: unknown;
  precioKg?: unknown;
  ventaId?: unknown;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const apiKey = Deno.env.get("PEY_API_KEY");
  if (!apiKey) {
    // Sin llave no se inventa un QR real: la demo pública usa su modo simulación.
    return json(
      { error: "PEY_API_KEY no configurada en secretos de Supabase" },
      503,
    );
  }

  let body: CobroRequest;
  try {
    body = (await req.json()) as CobroRequest;
  } catch {
    return json({ error: "JSON inválido" }, 400);
  }

  // Validación de monto: CoDi admite $1 a $12,500 MXN por cobro.
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount < 1 || amount > 12500) {
    return json(
      { error: "El monto debe estar entre $1 y $12,500 MXN" },
      400,
    );
  }
  const amountRedondeado = Math.round(amount * 100) / 100;

  const conceptCrudo = typeof body.concept === "string" && body.concept.trim()
    ? body.concept.trim()
    : "Venta SIMA Citricos";
  const concept = conceptCrudo.slice(0, 40);

  // Referencia numérica de 7 dígitos para conciliar (reloj + azar).
  const numRef = String(
    Math.floor(1000000 + Math.random() * 9000000),
  );

  const ventaId = typeof body.ventaId === "string" && body.ventaId
    ? body.ventaId.slice(0, 80)
    : `venta-${Date.now()}`;

  const payload: Record<string, unknown> = {
    amount: amountRedondeado,
    concept,
    expiration: 3600, // 1 hora: un QR sin expiración se puede pagar varias veces
    numRef,
    generateImage: true,
    metadata: {
      ventaId,
      origen: "sima-citricos-hackaton-2026",
      ...(typeof body.citrico === "string"
        ? { citrico: body.citrico.slice(0, 40) }
        : {}),
      ...(Number.isFinite(Number(body.kilos))
        ? { kilos: String(body.kilos) }
        : {}),
      ...(Number.isFinite(Number(body.precioKg))
        ? { precioKg: String(body.precioKg) }
        : {}),
    },
  };

  const bankAccountId = Deno.env.get("PEY_BANK_ACCOUNT_ID");
  if (bankAccountId) payload.bankAccountId = bankAccountId;

  let peyRes: Response;
  try {
    peyRes = await fetch("https://api.pey.mx/codi/qr", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return json({ error: "No se pudo contactar la API de Pey" }, 502);
  }

  const peyBody = (await peyRes.json().catch(() => ({}))) as {
    id?: string;
    qrString?: string;
    qrImage?: string | null;
    error?: { message?: string; type?: string };
  };

  if (!peyRes.ok || !peyBody.id) {
    // Mensajes típicos de Pey: llave sin CoDi habilitado o sin cuenta ligada.
    return json(
      {
        error: peyBody.error?.message ?? "Pey rechazó la creación del QR",
        tipo: peyBody.error?.type ?? null,
      },
      502,
    );
  }

  // Registro del cobro en Supabase (best-effort: si la tabla aún no existe,
  // el QR ya creado se devuelve igual y el webhook reconcilia por numRef).
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (supabaseUrl && serviceKey) {
    try {
      await fetch(`${supabaseUrl}/rest/v1/cobros_codi`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          venta_id: ventaId,
          pey_qr_id: peyBody.id,
          num_ref: numRef,
          monto: amountRedondeado,
          concepto: concept,
          estado: "esperando_pago",
          expira_en: new Date(Date.now() + 3600_000).toISOString(),
        }),
      });
    } catch {
      // No bloquear la respuesta por el registro.
    }
  }

  return json({
    id: peyBody.id,
    qrString: peyBody.qrString ?? null,
    qrImage: peyBody.qrImage ?? null,
    amount: amountRedondeado,
    concept,
    numRef,
    ventaId,
    expiraEnSegundos: 3600,
  });
});

export {};
