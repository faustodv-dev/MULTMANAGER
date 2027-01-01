-- Multi-Meta: credenciais da WhatsApp Cloud API POR UNIDADE.
-- Cada unidade pode ter sua própria conta Meta (token/WABA/app-secret/verify próprios),
-- assim como já é multi-chip/multi-unidade no Baileys. O phone_number_id segue em units.
-- Campos nulos => fallback para as envs globais (WHATSAPP_*), mantendo compat com a conta única.
alter table unit_secrets
  add column if not exists wa_token text,
  add column if not exists wa_waba_id text,
  add column if not exists wa_app_secret text,
  add column if not exists wa_verify_token text,
  add column if not exists wa_api_version text;
