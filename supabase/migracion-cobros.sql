-- SIMA Cítricos + CoDi — tablas de cobros (Hackatón México 2026)
-- Ejecutar en Supabase → SQL Editor. No toca tablas existentes de SIMA.
-- RLS activado sin políticas públicas: solo las Edge Functions con
-- service_role leen/escriben. Nada de esto se expone a anon.

create table if not exists public.cobros_codi (
  id uuid primary key default gen_random_uuid(),
  venta_id text not null,
  pey_qr_id text,
  num_ref text,
  monto numeric(10,2) not null check (monto >= 1 and monto <= 12500),
  monto_pagado numeric(10,2),
  concepto text,
  estado text not null default 'esperando_pago'
    check (estado in ('esperando_pago', 'pagado', 'expirado')),
  expira_en timestamptz,
  pagado_en timestamptz,
  creado_en timestamptz not null default now()
);

create index if not exists cobros_codi_pey_qr_id_idx
  on public.cobros_codi (pey_qr_id);
create index if not exists cobros_codi_num_ref_idx
  on public.cobros_codi (num_ref);
create index if not exists cobros_codi_venta_id_idx
  on public.cobros_codi (venta_id);

create table if not exists public.pey_webhook_events (
  id uuid primary key default gen_random_uuid(),
  webhook_id text not null unique,  -- idempotencia ante reenvíos de Pey
  tipo_evento text,
  payload jsonb not null,
  recibido_en timestamptz not null default now()
);

alter table public.cobros_codi enable row level security;
alter table public.pey_webhook_events enable row level security;
-- Sin políticas: anon y authenticated no ven nada; service_role bypassa RLS.
