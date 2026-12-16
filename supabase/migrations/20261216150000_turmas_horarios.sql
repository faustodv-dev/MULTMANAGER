-- Quadro de horários por unidade: de-para turma -> dia/horário.
-- A ponte do MULT não entrega dia/horário das turmas, então a MIA consulta aqui.
-- Fonte da verdade = este banco (as linhas são atualizadas sob demanda quando
-- entra/muda turma; por isso o seed NÃO fica no repo, só o esquema).
create table if not exists public.turmas_horarios (
  id uuid primary key default gen_random_uuid(),
  unit_id text not null,
  turma text not null,              -- código da turma no MULT (ex.: 004INF)
  area text,                        -- bloco do quadro (Informática, Hardware e Redes...)
  dia_semana text not null,         -- Segunda, Terça, ... Sábado
  horario text not null,            -- ex.: 08:00–10:00
  ativo boolean not null default true,
  atualizado_em timestamptz not null default now(),
  unique (unit_id, turma)
);
create index if not exists idx_turmas_horarios_unit on public.turmas_horarios(unit_id, ativo);

alter table public.turmas_horarios enable row level security;
-- Sem política para authenticated: leitura/escrita só pelo backend (service role),
-- igual às tabelas operacionais. A MIA lê via service role.
