# SIMA Cítricos + CoDi — Hackatón México 2026

Cobro con CoDi para productores citrícolas de Martínez de la Torre, Veracruz,
integrado a [SIMA Cítricos](https://simainfocitricos.com), el sistema de
información de precios de cítricos nacido en el punto de acopio: el productor
reporta el precio con foto y GPS, se verifica y se publica el promedio.

La idea: el mismo productor que consulta el precio puede cobrar su venta con
un QR CoDi, sin terminal y sin comisión, con botones grandes pensados para
quien apenas usa el teléfono.

## Cómo funciona

1. El productor captura cítrico, kilos y precio por kilo en la demo.
2. La Edge Function `crear-cobro` valida el monto ($1–$12,500 MXN), pide el
   QR a la API de Pey (`POST https://api.pey.mx/codi/qr`, expiración 1 h) y
   registra el cobro en Supabase.
3. El comprador escanea el QR con la app de su banco y autoriza el pago.
4. Pey avisa por webhook; `webhook-pey` verifica la firma (Standard Webhooks,
   HMAC-SHA256), es idempotente por `webhook-id` y marca el cobro como pagado.

La llave de Pey y el secreto del webhook viven solo como secretos de Supabase
(`PEY_API_KEY`, `PEY_WEBHOOK_SECRET`), nunca en el HTML público ni en este repo.

## Contenido

| Archivo | Qué es |
|---|---|
| `index.html` | Demo autocontenida, botones grandes. Sin parámetros corre en **simulación declarada** (QR marcado DEMO). Con `?fn=<url de crear-cobro>` cobra real. |
| `supabase/functions/crear-cobro/index.ts` | Crea el QR CoDi y registra el cobro. |
| `supabase/functions/webhook-pey/index.ts` | Recibe el aviso de pago, verifica firma y marca pagado. |
| `supabase/migracion-cobros.sql` | Tablas `cobros_codi` y `pey_webhook_events`, RLS sin políticas públicas. |

## Estado (14 dic 2026)

- Cuenta CoDi registrada en Pey, en activación en Banxico (máx. 5 días hábiles).
- API key creada y vinculada a la cuenta; webhook habilitado hacia `webhook-pey`.
- SQL ejecutado y ambas Edge Functions desplegadas en Supabase.
- Mientras la cuenta activa, la demo pública corre en simulación declarada;
  el código real ya está desplegado y responde.

API de Pey verificada contra su OpenAPI público (v2026-10-20) el 14 dic 2026.
El payload exacto del webhook no está en el OpenAPI público: `webhook-pey` lo
extrae de forma defensiva y deja el TODO marcado para ajustarlo con el primer
evento real.
