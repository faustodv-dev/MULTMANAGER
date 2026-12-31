-- Transporte de WhatsApp por unidade: 'baileys' (gateway Render, padrão) ou 'cloud' (WhatsApp Cloud API/Meta).
-- Padrão 'baileys' => nada muda até virarmos a chave de uma unidade.
alter table public.units add column if not exists transporte text not null default 'baileys';
alter table public.units add column if not exists wa_phone_number_id text; -- Phone Number ID da Cloud API (resolve a unidade no webhook)

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'units_transporte_chk') then
    alter table public.units add constraint units_transporte_chk check (transporte in ('baileys','cloud'));
  end if;
end $$;
create index if not exists idx_units_wa_phone_number_id on public.units(wa_phone_number_id) where wa_phone_number_id is not null;
