import { supabase, CFG, usuarioDaRequisicao, podeModulo, lerCorpo, hojeSP, digitos, reais, dataBr, registrar } from './_lib/base.js';
import { ponte } from './_lib/ponte.js';
import { rodarSnapshotBi, METRICAS } from './_lib/bi.js';
import { diarioDoAluno } from './_lib/diario.js';
import { segredosUnidade } from './_lib/conversa.js';
import { atenderInterno } from './_lib/agente_interno.js';
import { embutir } from './_lib/ia.js';
import { cloudEnviarTemplate, cloudCriarTemplate, cloudCfgUnidade } from './_lib/whatsapp_cloud.js';
import { TEMPLATES_DEF, templatePara } from './_lib/wa_templates.js';
import { createRequire } from 'module';

// Carrega o pacote de manuais da MIA (api/_data/manuais_seed.json) de forma compatível com ESM.
const requireCjs = createRequire(import.meta.url);

export const config = { maxDuration: 60 };

const DEPARTAMENTOS = ['financeiro', 'pedagogico', 'encaminhamento'];

/* ───────── datas / períodos ───────── */
const emSP = () => new Date(`${hojeSP()}T12:00:00-03:00`);
function somaDias(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
const iso = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
function semanaISO(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dia = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dia);
  const ano = t.getUTCFullYear();
  const sem = Math.ceil(((t - new Date(Date.UTC(ano, 0, 1))) / 86400000 + 1) / 7);
  return { ano, sem, segunda: somaDias(d, -(dia - 1)), domingo: somaDias(d, 7 - dia) };
}
function refsAtuais() {
  const hoje = emSP();
  const w = semanaISO(hoje);
  return { dia: iso(hoje), semana: `${w.ano}-W${String(w.sem).padStart(2, '0')}`, mes: iso(hoje).slice(0, 7) };
}
function periodoDoPop(pop, hoje) {
  const mes = iso(hoje).slice(0, 7);
  if (pop.frequencia === 'diaria') return { ref: iso(hoje), data: iso(hoje), prazo: iso(hoje) };
  if (pop.frequencia === 'semanal') {
    const w = semanaISO(hoje);
    return { ref: `${w.ano}-W${String(w.sem).padStart(2, '0')}`, data: iso(w.segunda), prazo: iso(w.domingo) };
  }
  if (pop.frequencia === 'dia_fixo') {
    const dia = Math.min(Math.max(pop.dia_do_mes || 1, 1), 28);
    const d = new Date(hoje); d.setDate(dia);
    return { ref: mes, data: iso(d), prazo: iso(d) };
  }
  const ultimo = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0);
  return { ref: mes, data: `${mes}-01`, prazo: iso(ultimo) };
}

/** Gera as execuções do período que ainda não existem (1 leitura + 1 inserção em lote, no máximo). */
async function gerarExecucoes(unitId, departamento) {
  const { data: pops } = await supabase.from('pops').select('*').eq('unit_id', unitId).eq('departamento', departamento).eq('ativo', true);
  if (!pops?.length) return;
  const hoje = emSP();
  const alvo = pops.map((pop) => ({ pop, p: periodoDoPop(pop, hoje) }));
  const refs = [...new Set(alvo.map((a) => a.p.ref))];
  const { data: existentes } = await supabase.from('pop_execucoes').select('pop_id, periodo_ref')
    .eq('unit_id', unitId).eq('departamento', departamento).in('periodo_ref', refs);
  const tem = new Set((existentes || []).map((e) => `${e.pop_id}|${e.periodo_ref}`));
  const novos = alvo.filter((a) => !tem.has(`${a.pop.id}|${a.p.ref}`)).map(({ pop, p }) => ({
    unit_id: unitId, pop_id: pop.id, departamento, titulo: pop.titulo, procedimento: pop.procedimento,
    frequencia: pop.frequencia, periodo_ref: p.ref, data_prevista: p.data, prazo: p.prazo, responsavel_id: null
  }));
  if (novos.length) await supabase.from('pop_execucoes').insert(novos);
}

async function execucoesDoPeriodo(unitId, departamento) {
  const r = refsAtuais();
  const { data } = await supabase.from('pop_execucoes').select('*')
    .eq('unit_id', unitId).eq('departamento', departamento).in('periodo_ref', [r.dia, r.semana, r.mes])
    .order('data_prevista', { ascending: true });
  return data || [];
}

async function listarColaboradores(unitId) {
  const { data } = await supabase.from('profiles').select('id, nome, email, papel')
    .eq('ativo', true).or(`unit_id.eq.${unitId},papel.eq.master`).order('nome');
  return data || [];
}

function resumoDe(cards, execs) {
  const hoje = hojeSP(), mes = hoje.slice(0, 7);
  const abertos = cards.filter((c) => c.status !== 'resolvido');
  const popsHoje = execs.filter((e) => e.frequencia === 'diaria');
  return {
    atendimentos_abertos: abertos.length,
    atendimentos_alta: abertos.filter((c) => c.prioridade === 'alta').length,
    atendimentos_resolvidos_mes: cards.filter((c) => c.status === 'resolvido' && (c.resolvido_em || '').slice(0, 7) === mes).length,
    atendimentos_total: cards.length,
    pops_feitos: execs.filter((e) => e.status === 'feito').length, pops_total: execs.length,
    pops_pct: execs.length ? Math.round((execs.filter((e) => e.status === 'feito').length / execs.length) * 100) : 0,
    pops_atrasados: execs.filter((e) => e.status !== 'feito' && e.prazo && e.prazo < hoje).length,
    pops_hoje_feitos: popsHoje.filter((e) => e.status === 'feito').length, pops_hoje_total: popsHoje.length
  };
}

/** Grava um Informativo no sistema escolar (só quando há aluno vinculado). */
async function informativo(unitId, codAlu, texto) {
  if (!codAlu) return;
  await ponte(unitId, 'registrar_ocorrencia', {
    cod_alu: String(codAlu), texto: `[CRM] ${texto}`.slice(0, 1000),
    chave: `crm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }).catch(() => null);
}

/* ───────── Vínculo manual aluno↔conversa (tela Atendimento) ───────── */
const grupoDeAluno = (a) => ({
  nome_responsavel: a.nome_responsavel || null,
  cpf_responsavel: a.cpf_responsavel || null,
  alunos: [{ cod_alu: String(a.cod_alu), nome: a.nome, matriculas: a.matriculas || [] }]
});
const cursosAtivos = (matriculas) => (matriculas || []).filter((m) => /ativo/i.test(m.status)).map((m) => m.curso_nome);

async function vinculo(res, acao, unitId, b, eu) {
  // Busca candidatos por código do aluno OU por CPF/telefone do responsável.
  if (acao === 'vincular_buscar') {
    const codigo = digitos(b.codigo || ''), cpf = digitos(b.cpf || ''), fone = digitos(b.telefone || '');
    let candidatos = [];
    if (codigo) {
      const a = await ponte(unitId, 'aluno', { cod_alu: codigo }).catch(() => null);
      if (a) candidatos = [{
        cod_alu: String(a.cod_alu), nome: a.nome, ativo: a.ativo,
        nome_responsavel: a.nome_responsavel || null, cpf_responsavel: a.cpf_responsavel || null,
        whatsapp: a.whatsapp || null, whatsapp_responsavel: a.whatsapp_responsavel || null,
        cursos: cursosAtivos(a.matriculas), grupo: grupoDeAluno(a)
      }];
    } else if (cpf.length === 11 || fone.length >= 10) {
      const grupos = cpf.length === 11
        ? await ponte(unitId, 'buscar_cpf', { cpf })
        : await ponte(unitId, 'buscar_telefone', { telefone: fone });
      for (const g of (grupos || [])) {
        const grupo = {
          nome_responsavel: g.nome_responsavel || null, cpf_responsavel: g.cpf_responsavel || null,
          alunos: (g.alunos || []).map((a) => ({ cod_alu: String(a.cod_alu), nome: a.nome, matriculas: a.matriculas || [] }))
        };
        for (const a of (g.alunos || [])) candidatos.push({
          cod_alu: String(a.cod_alu), nome: a.nome, ativo: a.ativo,
          nome_responsavel: g.nome_responsavel || null, cpf_responsavel: g.cpf_responsavel || null,
          whatsapp: a.whatsapp || null, whatsapp_responsavel: a.whatsapp_responsavel || g.whatsapp_responsavel || null,
          cursos: cursosAtivos(a.matriculas), grupo
        });
      }
    } else {
      return res.status(400).json({ erro: 'parametros', mensagem: 'Informe o código do aluno, ou CPF/telefone do responsável.' });
    }
    return res.status(200).json({ ok: true, candidatos });
  }

  // vincular/desvincular operam sobre a conversa
  const { data: conversa } = await supabase.from('conversas').select('*').eq('id', b.conversa_id).eq('unit_id', unitId).maybeSingle();
  if (!conversa) return res.status(404).json({ erro: 'conversa_nao_encontrada' });
  const fone = digitos(conversa.telefone || '');

  if (acao === 'desvincular_aluno') {
    if (fone) await supabase.from('vinculos_telefone').delete().eq('unit_id', unitId).eq('telefone', fone);
    const ctx = { ...(conversa.contexto || {}) }; delete ctx.grupo; ctx.vinculo_manual = false;
    await supabase.from('conversas').update({ identidade_confirmada: false, cod_alus: [], nome_responsavel: null, cpf_responsavel: null, contexto: ctx }).eq('id', conversa.id);
    return res.status(200).json({ ok: true });
  }

  // vincular_aluno
  const cod = digitos(b.cod_alu || '');
  if (!cod) return res.status(400).json({ erro: 'sem_codigo', mensagem: 'Código do aluno é obrigatório.' });
  let grupo = (b.grupo && Array.isArray(b.grupo.alunos) && b.grupo.alunos.length) ? b.grupo : null;
  if (!grupo || !grupo.alunos.some((x) => String(x.cod_alu) === cod)) {
    const a = await ponte(unitId, 'aluno', { cod_alu: cod }); // valida o código no MULT
    grupo = grupoDeAluno(a);
  }
  const nomeAluno = (grupo.alunos.find((x) => String(x.cod_alu) === cod) || grupo.alunos[0] || {}).nome || null;

  if (fone) {
    await supabase.from('vinculos_telefone').upsert({
      unit_id: unitId, telefone: fone, cod_alu: cod, grupo, nome_aluno: nomeAluno,
      criado_por: eu.id, criado_por_nome: eu.nome || null, criado_em: new Date().toISOString()
    }, { onConflict: 'unit_id,telefone' });
  }
  const ctx = { ...(conversa.contexto || {}), grupo, confirmado_por: 'vinculo_manual', confirmado_em: new Date().toISOString(), vinculo_manual: true };
  await supabase.from('conversas').update({
    identidade_confirmada: true,
    cod_alus: grupo.alunos.map((x) => String(x.cod_alu)),
    nome_responsavel: grupo.nome_responsavel || null,
    cpf_responsavel: grupo.cpf_responsavel || null,
    contexto: ctx
  }).eq('id', conversa.id);
  // Carimba os cards desta conversa que estavam sem aluno (os antigos e os que vierem).
  await supabase.from('cards').update({ cod_alu: cod, nome_aluno: nomeAluno }).eq('unit_id', unitId).eq('conversa_id', conversa.id).is('cod_alu', null);
  return res.status(200).json({ ok: true, cod_alu: cod, nome_aluno: nomeAluno, grupo });
}

/* ───────── Notas (lançamento pedagógico no MULT, via ponte) ───────── */
async function notas(res, acao, unitId, b, eu) {
  const cod = digitos(b.cod_alu || b.codigo || '');

  // Busca aluno por código OU CPF do responsável (reaproveita o padrão do vínculo).
  if (acao === 'nota_buscar') {
    const cpf = digitos(b.cpf || '');
    let alunos = [];
    if (cod) {
      const a = await ponte(unitId, 'aluno', { cod_alu: cod }).catch(() => null);
      if (a) alunos = [{ cod_alu: String(a.cod_alu), nome: a.nome, ativo: a.ativo, cursos: cursosAtivos(a.matriculas) }];
    } else if (cpf.length === 11) {
      const grupos = await ponte(unitId, 'buscar_cpf', { cpf });
      for (const g of (grupos || [])) for (const a of (g.alunos || []))
        alunos.push({ cod_alu: String(a.cod_alu), nome: a.nome, ativo: a.ativo, cursos: cursosAtivos(a.matriculas) });
    } else {
      return res.status(400).json({ erro: 'parametros', mensagem: 'Informe o código do aluno ou o CPF do responsável.' });
    }
    return res.status(200).json({ ok: true, alunos });
  }

  if (!cod) return res.status(400).json({ erro: 'sem_codigo', mensagem: 'Código do aluno é obrigatório.' });

  // Opções de lançamento (matrículas + módulos + critérios) e notas já lançadas.
  if (acao === 'nota_opcoes') {
    const [opcoes, lista] = await Promise.all([
      ponte(unitId, 'nota_opcoes', { cod_alu: cod }),
      ponte(unitId, 'nota_listar', { cod_alu: cod, limite: 50 }).catch(() => [])
    ]);
    return res.status(200).json({ ok: true, ...opcoes, notas: lista });
  }

  if (acao === 'nota_lancar') {
    const modulos = Array.isArray(b.modulos) ? b.modulos : String(b.modulo || '').split('|');
    const modulo = modulos.map((m) => digitos(String(m))).filter(Boolean).join('|');
    const chave = `nota|${unitId}|${cod}|${b.cod_mat}|${b.criterio}|${modulo}|${b.data || ''}|${String(b.valor).replace(',', '.')}`;
    const r = await ponte(unitId, 'lancar_nota', {
      cod_alu: cod, cod_mat: String(b.cod_mat || ''), criterio: String(b.criterio || ''),
      valor: String(b.valor ?? ''), modulo, data: String(b.data || ''), chave
    });
    await registrar('crm', 'nota_lancar', true, { unitId, detalhe: { por: eu.nome || eu.id, cod_alu: cod, cod_mat: b.cod_mat, criterio: b.criterio, valor: r.valor, cod: r.cod } });
    const lista = await ponte(unitId, 'nota_listar', { cod_alu: cod, limite: 50 }).catch(() => []);
    return res.status(200).json({ ok: true, lancada: r, notas: lista });
  }

  if (acao === 'nota_remover') {
    await ponte(unitId, 'remover_nota', { cod: String(b.cod || '') });
    await registrar('crm', 'nota_remover', true, { unitId, detalhe: { por: eu.nome || eu.id, cod_alu: cod, cod: b.cod } });
    const lista = await ponte(unitId, 'nota_listar', { cod_alu: cod, limite: 50 }).catch(() => []);
    return res.status(200).json({ ok: true, notas: lista });
  }

  return res.status(400).json({ erro: 'acao_desconhecida' });
}

/* ───────── BI de Metas (snapshots diários + metas digitadas) ───────── */
async function bi(res, acao, unitId, b, eu) {
  const master = eu.papel === 'master';

  if (acao === 'bi_snapshot_agora') {
    if (!master) return res.status(403).json({ erro: 'sem_permissao' });
    const resumo = await rodarSnapshotBi();
    return res.status(200).json({ ok: true, resumo });
  }

  if (acao === 'bi_meta_salvar') {
    if (!master) return res.status(403).json({ erro: 'sem_permissao' });
    const periodo = String(b.periodo || '').slice(0, 7);
    const alvo = Number(String(b.alvo).replace(',', '.'));
    if (!b.unit_id || !b.metrica || !/^\d{4}-\d{2}$/.test(periodo) || !isFinite(alvo)) {
      return res.status(400).json({ erro: 'parametros', mensagem: 'Informe unidade, métrica, período (aaaa-mm) e alvo.' });
    }
    await supabase.from('metas').upsert({
      unit_id: String(b.unit_id), metrica: String(b.metrica), periodo, alvo,
      atualizado_por: eu.nome || eu.id, atualizado_em: new Date().toISOString()
    }, { onConflict: 'unit_id,metrica,periodo' });
    return res.status(200).json({ ok: true });
  }

  if (acao === 'bi_meta_remover') {
    if (!master) return res.status(403).json({ erro: 'sem_permissao' });
    await supabase.from('metas').delete()
      .eq('unit_id', String(b.unit_id)).eq('metrica', String(b.metrica)).eq('periodo', String(b.periodo || '').slice(0, 7));
    return res.status(200).json({ ok: true });
  }

  // bi_dados: snapshots do período + metas do mês. Master vê todas; demais, a sua unidade.
  const dias = Math.min(Math.max(Number(b.dias) || 60, 7), 180);
  const desde = iso(somaDias(emSP(), -dias));
  const periodo = /^\d{4}-\d{2}$/.test(String(b.periodo || '')) ? String(b.periodo) : hojeSP().slice(0, 7);
  const { data: todas } = await supabase.from('units').select('id, name').order('name');
  const unidades = master ? (todas || []) : (todas || []).filter((u) => u.id === eu.unit_id);
  const ids = unidades.map((u) => u.id);
  const [snapsR, metasR] = await Promise.all([
    supabase.from('bi_snapshots').select('unit_id, data, metricas').in('unit_id', ids).gte('data', desde).order('data', { ascending: true }),
    supabase.from('metas').select('unit_id, metrica, periodo, alvo').in('unit_id', ids).eq('periodo', periodo)
  ]);
  return res.status(200).json({
    ok: true, master, metricas: METRICAS, unidades, periodo,
    snapshots: snapsR.data || [], metas: metasR.data || []
  });
}

/* ───────── Feriados e fechamentos (configurações da unidade) ───────── */
async function feriados(res, acao, unitId, b, eu) {
  if (acao === 'feriados_listar') {
    const { data: rows } = await supabase.from('feriados').select('*')
      .or(`unit_id.is.null,unit_id.eq.${unitId}`)
      .order('recorrente', { ascending: false }).order('mes', { ascending: true, nullsFirst: false })
      .order('dia', { ascending: true, nullsFirst: false }).order('data', { ascending: true, nullsFirst: false });
    return res.status(200).json({ ok: true, feriados: rows || [] });
  }
  if (acao === 'feriado_criar') {
    const nome = String(b.nome || '').trim();
    if (!nome) return res.status(400).json({ erro: 'sem_nome', mensagem: 'Informe o nome do feriado ou fechamento.' });
    const escopo = ['municipal', 'recesso'].includes(b.escopo) ? b.escopo : 'municipal';
    const recorrente = !!b.recorrente;
    const bruto = String(b.data || '');
    let data = null, dia = null, mes = null;
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(bruto) ? bruto
      : (/^\d{2}\/\d{2}\/\d{4}$/.test(bruto) ? bruto.split('/').reverse().join('-') : '');
    if (!iso) return res.status(400).json({ erro: 'data_invalida', mensagem: 'Informe uma data válida.' });
    if (recorrente) { mes = parseInt(iso.slice(5, 7), 10); dia = parseInt(iso.slice(8, 10), 10); }
    else { data = iso; }
    const { data: ins, error } = await supabase.from('feriados')
      .insert({ unit_id: unitId, escopo, nome, data, dia, mes, recorrente, criado_por: eu.id })
      .select('id').maybeSingle();
    if (error) return res.status(500).json({ erro: 'erro', mensagem: error.message });
    return res.status(200).json({ ok: true, id: ins?.id });
  }
  if (acao === 'feriado_remover') {
    // Só remove feriado da PRÓPRIA unidade — nacionais (unit_id null) ficam protegidos.
    const { error } = await supabase.from('feriados').delete().eq('id', String(b.id || '')).eq('unit_id', unitId);
    if (error) return res.status(500).json({ erro: 'erro', mensagem: error.message });
    return res.status(200).json({ ok: true });
  }
}

/* ───────── Mural de novidades/avisos internos (equipe) ───────── */
async function novidades(res, acao, unitId, b, eu) {
  // Feed de quem está vendo: publicadas, da sua unidade ou de todas (unit_id null).
  if (acao === 'novidades_feed') {
    const { data: itens } = await supabase.from('novidades').select('*')
      .eq('publicado', true).or(`unit_id.is.null,unit_id.eq.${eu.unit_id}`)
      .order('fixado', { ascending: false }).order('criado_em', { ascending: false }).limit(50);
    const ids = (itens || []).map((n) => n.id);
    let lidos = new Set();
    if (ids.length) {
      const { data: ls } = await supabase.from('novidades_leituras').select('novidade_id').eq('user_id', eu.id).in('novidade_id', ids);
      lidos = new Set((ls || []).map((l) => l.novidade_id));
    }
    const lista = (itens || []).map((n) => ({ ...n, lido: lidos.has(n.id) }));
    return res.status(200).json({ ok: true, novidades: lista, nao_lidas: lista.filter((n) => !n.lido).length, modal: lista.find((n) => n.tipo === 'importante' && !n.lido) || null });
  }
  if (acao === 'novidade_marcar_lida') {
    if (!b.id) return res.status(400).json({ erro: 'sem_id' });
    await supabase.from('novidades_leituras').upsert({ novidade_id: String(b.id), user_id: eu.id, lido_em: new Date().toISOString() }, { onConflict: 'novidade_id,user_id' });
    return res.status(200).json({ ok: true });
  }
  if (acao === 'novidade_marcar_todas') {
    const { data: itens } = await supabase.from('novidades').select('id').eq('publicado', true).or(`unit_id.is.null,unit_id.eq.${eu.unit_id}`);
    const linhas = (itens || []).map((n) => ({ novidade_id: n.id, user_id: eu.id, lido_em: new Date().toISOString() }));
    if (linhas.length) await supabase.from('novidades_leituras').upsert(linhas, { onConflict: 'novidade_id,user_id' });
    return res.status(200).json({ ok: true });
  }

  // Daqui pra baixo: só master (publicar/gerir/ver quem leu).
  if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });

  if (acao === 'novidades_admin') {
    const { data: itens } = await supabase.from('novidades').select('*').order('criado_em', { ascending: false }).limit(100);
    const { data: leituras } = await supabase.from('novidades_leituras').select('novidade_id');
    const cont = {};
    for (const l of (leituras || [])) cont[l.novidade_id] = (cont[l.novidade_id] || 0) + 1;
    const { data: perfis } = await supabase.from('profiles').select('unit_id').eq('ativo', true);
    const totalTodas = (perfis || []).length;
    const porUnidade = {};
    for (const p of (perfis || [])) porUnidade[p.unit_id] = (porUnidade[p.unit_id] || 0) + 1;
    const lista = (itens || []).map((n) => ({ ...n, lidos: cont[n.id] || 0, total: n.unit_id ? (porUnidade[n.unit_id] || 0) : totalTodas }));
    return res.status(200).json({ ok: true, novidades: lista });
  }
  if (acao === 'novidade_leitores') {
    const { data: nov } = await supabase.from('novidades').select('*').eq('id', String(b.id || '')).maybeSingle();
    if (!nov) return res.status(404).json({ erro: 'nao_encontrada' });
    let q = supabase.from('profiles').select('id, nome, email, unit_id').eq('ativo', true);
    if (nov.unit_id) q = q.eq('unit_id', nov.unit_id);
    const { data: perfis } = await q;
    const { data: ls } = await supabase.from('novidades_leituras').select('user_id, lido_em').eq('novidade_id', nov.id);
    const quando = {};
    for (const l of (ls || [])) quando[l.user_id] = l.lido_em;
    const leram = [], faltam = [];
    for (const p of (perfis || [])) {
      if (quando[p.id]) leram.push({ nome: p.nome || p.email, lido_em: quando[p.id] });
      else faltam.push({ nome: p.nome || p.email });
    }
    leram.sort((a, x) => (a.lido_em < x.lido_em ? 1 : -1));
    return res.status(200).json({ ok: true, titulo: nov.titulo, leram, faltam });
  }
  if (acao === 'novidade_salvar') {
    const titulo = String(b.titulo || '').trim();
    if (!titulo) return res.status(400).json({ erro: 'sem_titulo', mensagem: 'Informe o título.' });
    const reg = {
      titulo, corpo: String(b.corpo || ''),
      tipo: ['novidade', 'aviso', 'importante'].includes(b.tipo) ? b.tipo : 'novidade',
      fixado: !!b.fixado, unit_id: b.unit_id ? String(b.unit_id) : null,
      anexo_url: b.anexo_url ? String(b.anexo_url) : null,
      publicado: b.publicado !== false, atualizado_em: new Date().toISOString()
    };
    if (b.id) {
      const { error } = await supabase.from('novidades').update(reg).eq('id', String(b.id));
      if (error) return res.status(500).json({ erro: 'erro', mensagem: error.message });
      return res.status(200).json({ ok: true, id: b.id });
    }
    const { data: ins, error } = await supabase.from('novidades').insert({ ...reg, criado_por: eu.id }).select('id').maybeSingle();
    if (error) return res.status(500).json({ erro: 'erro', mensagem: error.message });
    return res.status(200).json({ ok: true, id: ins?.id });
  }
  if (acao === 'novidade_remover') {
    const { error } = await supabase.from('novidades').delete().eq('id', String(b.id || ''));
    if (error) return res.status(500).json({ erro: 'erro', mensagem: error.message });
    return res.status(200).json({ ok: true });
  }
  return res.status(400).json({ erro: 'acao_desconhecida' });
}

const unidadeDe = (perfil, corpo) => (perfil.papel === 'master' ? String(corpo.unidade || perfil.unit_id || 'rio_verde') : perfil.unit_id);

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const eu = await usuarioDaRequisicao(req);
  if (!eu) return res.status(401).json({ erro: 'nao_autenticado' });

  const b = await lerCorpo(req);
  const acao = String(b.acao || '');
  const unitId = unidadeDe(eu, b);

  // Dashboard (tela inicial): agrega só dados do CRM (Supabase), nos módulos que o usuário tem.
  if (acao === 'dashboard') {
    try { return await dashboard(res, eu, unitId, b); }
    catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Agência de Emprego: empresas parceiras + vagas (por unidade). Acesso: encaminhamento/admin/master.
  if (acao.startsWith('agencia_')) {
    const podeAg = eu.papel === 'master' || eu.papel === 'admin' || (eu.modulos || []).includes('encaminhamento');
    if (!podeAg) return res.status(403).json({ erro: 'sem_permissao' });
    try { return await agencia(res, acao, unitId, b); }
    catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Vínculo manual aluno↔conversa (tela Atendimento): nível de conversa, fora do gate de departamento.
  if (acao === 'vincular_buscar' || acao === 'vincular_aluno' || acao === 'desvincular_aluno') {
    if (eu.papel !== 'master' && eu.unit_id !== unitId) return res.status(403).json({ erro: 'sem_permissao' });
    try { return await vinculo(res, acao, unitId, b, eu); }
    catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Cards abertos de uma conversa/aluno (tela Conversas, ao encerrar): nível de conversa.
  if (acao === 'cards_abertos') {
    if (eu.papel !== 'master' && eu.unit_id !== unitId) return res.status(403).json({ erro: 'sem_permissao' });
    const cod = digitos(b.cod_alu || '');
    let q = supabase.from('cards').select('id, titulo, departamento, status, nome_aluno').eq('unit_id', unitId).neq('status', 'resolvido');
    if (b.conversa_id && cod) q = q.or(`conversa_id.eq.${b.conversa_id},cod_alu.eq.${cod}`);
    else if (cod) q = q.eq('cod_alu', cod);
    else if (b.conversa_id) q = q.eq('conversa_id', b.conversa_id);
    else return res.status(200).json({ ok: true, cards: [] });
    const { data } = await q.order('created_at', { ascending: true }).limit(20);
    return res.status(200).json({ ok: true, cards: data || [] });
  }

  // Feriados e fechamentos (configurações da unidade): nível de unidade, fora do gate de departamento.
  if (acao === 'feriados_listar' || acao === 'feriado_criar' || acao === 'feriado_remover') {
    if (eu.papel !== 'master' && eu.unit_id !== unitId) return res.status(403).json({ erro: 'sem_permissao' });
    try { return await feriados(res, acao, unitId, b, eu); }
    catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Diário de Bordo (2º Supabase, read-only): nível de unidade, fora do gate de departamento.
  if (acao === 'diario_aluno') {
    if (eu.papel !== 'master' && eu.unit_id !== unitId) return res.status(403).json({ erro: 'sem_permissao' });
    try {
      const cod = digitos(b.cod_alu || '');
      if (!cod) return res.status(400).json({ erro: 'sem_codigo', mensagem: 'Código do aluno é obrigatório.' });
      const r = await diarioDoAluno(unitId, cod);
      return res.status(200).json({ ok: true, ...r });
    } catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Cria/atualiza TODOS os templates das réguas na Meta, de uma vez, via API. SÓ master.
  // Idempotente: template que já existe conta como 'existente' (não duplica).
  if (acao === 'wa_templates_criar') {
    if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });
    try {
      // Multi-Meta: cria na WABA DA UNIDADE (se a unidade tiver credencial própria); senão, na env global.
      const cfg = await cloudCfgUnidade(unitId);
      const resultados = [];
      for (const def of TEMPLATES_DEF) resultados.push(await cloudCriarTemplate(def, cfg));
      const criados = resultados.filter((r) => r.ok && r.status !== 'existente').length;
      const existentes = resultados.filter((r) => r.status === 'existente').length;
      const erros = resultados.filter((r) => !r.ok).map((r) => ({ nome: r.nome, erro: r.erro }));
      await registrar('wa_cloud', 'criar_templates', erros.length === 0, { unitId, detalhe: { criados, existentes, erros: erros.length } });
      return res.status(200).json({ total: TEMPLATES_DEF.length, criados, existentes, erros });
    } catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Teste da WhatsApp Cloud API (Meta): envia um template para um número. SÓ master.
  // Não liga nenhuma unidade nem toca o Baileys — valida o canal oficial em produção com segurança.
  if (acao === 'wa_cloud_teste') {
    if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });
    try {
      const para = digitos(b.telefone || '');
      if (para.length < 10) return res.status(400).json({ erro: 'telefone_invalido' });
      // Multi-Meta: usa a credencial DA UNIDADE (se tiver); senão, a env global.
      const cfg = await cloudCfgUnidade(unitId);
      // Com categoria -> envia o template REAL da regua (com variaveis), pra validar visualmente.
      // Sem categoria -> template simples por nome/idioma (ex.: hello_world).
      let r;
      if (b.categoria) {
        const tp = templatePara(String(b.categoria), b.vars || {});
        if (!tp) return res.status(400).json({ erro: 'categoria_invalida' });
        r = await cloudEnviarTemplate(para, tp, { cfg, phoneId: cfg.phoneId });
      } else {
        r = await cloudEnviarTemplate(para, {
          nome: String(b.template || 'hello_world'),
          idioma: String(b.idioma || 'en_US')
        }, { cfg, phoneId: cfg.phoneId });
      }
      return res.status(200).json({ ok: r.ok, status: r.status, msgId: r.msgId, erro: r.erro });
    } catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // Agente interno de IA (chat da equipe): lança informativo nas ocorrências via ponte.
  // Mesmo nível de permissão do lançamento pedagógico (módulo 'pedagogico').
  if (acao === 'agente_interno') {
    if (!podeModulo(eu, unitId, 'pedagogico')) return res.status(403).json({ erro: 'sem_permissao' });
    try {
      const chaves = await segredosUnidade(unitId);
      const r = await atenderInterno({ unitId, chaves, mensagens: b.mensagens, unidadeNome: unitId, perfil: eu });
      await registrar('agente_interno', 'mensagem', true, { unitId, detalhe: { usuario: eu.id, ferramentas: (r.chamadas || []).map((c) => c.nome) } });
      return res.status(200).json({ ok: true, texto: r.texto, chamadas: r.chamadas });
    } catch (e) {
      await registrar('agente_interno', 'mensagem', false, { unitId, detalhe: { usuario: eu.id, erro: e.message } });
      return res.status(500).json({ erro: 'erro', mensagem: e.message });
    }
  }

  // Sincroniza a base de conhecimento da MIA. Só master. Dois passos:
  //  1) semeia: insere os manuais do pacote (api/_data/manuais_seed.json) que ainda não estão no banco;
  //  2) embeda os trechos sem vetor (lote de 50). Devolve inseridos/processados/pendentes.
  // Idempotente: só insere manual cujo nome ainda não existe (clicar de novo não duplica).
  if (acao === 'kb_reindexar') {
    if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });
    try {
      const chaves = await segredosUnidade(unitId);
      let inseridos = 0;
      try {
        const seed = requireCjs('./_data/manuais_seed.json');
        const porManual = {};
        for (const r of (Array.isArray(seed) ? seed : [])) (porManual[r.manual] ||= []).push(r);
        for (const [manual, trechos] of Object.entries(porManual)) {
          const { count } = await supabase.from('manuais_kb').select('id', { count: 'exact', head: true }).eq('manual', manual);
          if (count) continue; // manual já presente — não reinsere
          for (let i = 0; i < trechos.length; i += 100) {
            const lote = trechos.slice(i, i + 100).map((t) => ({ manual: t.manual, secao: t.secao, conteudo: t.conteudo }));
            const { error } = await supabase.from('manuais_kb').insert(lote);
            if (!error) inseridos += lote.length;
          }
        }
      } catch { /* sem pacote ou falha de leitura: segue só com os embeddings */ }

      const { data: linhas } = await supabase.from('manuais_kb').select('id, conteudo').is('embedding', null).limit(50);
      let feitos = 0;
      for (const l of (linhas || [])) {
        try {
          const emb = await embutir(l.conteudo, { chave: chaves.gemini, unitId });
          await supabase.from('manuais_kb').update({ embedding: emb, atualizado_em: new Date().toISOString() }).eq('id', l.id);
          feitos++;
        } catch { /* pula este trecho e segue */ }
      }
      const { count: pendentes } = await supabase.from('manuais_kb').select('id', { count: 'exact', head: true }).is('embedding', null);
      return res.status(200).json({ ok: true, inseridos, processados: feitos, pendentes: pendentes ?? 0 });
    } catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  // BI de Metas: leitura p/ admin/master (admin vê a sua unidade); escrita só master.
  if (acao.startsWith('bi_')) {
    if (eu.papel !== 'master' && eu.papel !== 'admin') return res.status(403).json({ erro: 'sem_permissao' });
    try { return await bi(res, acao, unitId, b, eu); }
    catch (e) { return res.status(e?.http || 500).json({ erro: e?.codigo || 'erro', mensagem: e.message }); }
  }

  // Notas (lançamento pedagógico no MULT): coordenação (módulo pedagógico) + admin/master.
  if (acao.startsWith('nota_')) {
    if (!podeModulo(eu, unitId, 'pedagogico')) return res.status(403).json({ erro: 'sem_permissao' });
    try { return await notas(res, acao, unitId, b, eu); }
    catch (e) { return res.status(e?.http || 500).json({ erro: e?.codigo || 'erro', mensagem: e.message, detalhes: e?.detalhes }); }
  }

  // Mural de novidades (equipe): feed/marcar p/ todos; publicar/gerir só master.
  if (acao.startsWith('novidade')) {
    try { return await novidades(res, acao, unitId, b, eu); }
    catch (e) { return res.status(500).json({ erro: 'erro', mensagem: e.message }); }
  }

  const dep = String(b.departamento || 'financeiro');
  if (!DEPARTAMENTOS.includes(dep)) return res.status(400).json({ erro: 'departamento_invalido' });
  if (!podeModulo(eu, unitId, dep)) return res.status(403).json({ erro: 'sem_permissao' });

  const cardDeB = async () => (await supabase.from('cards').select('*').eq('id', b.card_id).eq('unit_id', unitId).maybeSingle()).data;

  try {
    /* ───────── Carga única da tela ───────── */
    if (acao === 'crm_inicial') {
      await gerarExecucoes(unitId, dep);
      const [cardsR, colabs, execs] = await Promise.all([
        supabase.from('cards').select('*').eq('unit_id', unitId).eq('departamento', dep).neq('status', 'resolvido')
          .order('prioridade', { ascending: true }).order('updated_at', { ascending: false }),
        listarColaboradores(unitId),
        execucoesDoPeriodo(unitId, dep)
      ]);
      const cards = cardsR.data || [];
      return res.status(200).json({ ok: true, cards, colaboradores: colabs, execucoes: execs, resumo: resumoDe(cards, execs) });
    }

    /* ───────── Cards ───────── */
    if (acao === 'cards_listar') {
      const { data } = await supabase.from('cards').select('*').eq('unit_id', unitId).eq('departamento', dep)
        .neq('status', 'resolvido').order('prioridade', { ascending: true }).order('updated_at', { ascending: false });
      return res.status(200).json({ ok: true, cards: data || [] });
    }

    // Atendimentos ENCERRADOS (resolvidos) num período — para o filtro das telas de depto.
    // Separado do crm_inicial (que só traz os abertos) para não mexer nos KPIs do board.
    if (acao === 'cards_encerrados') {
      const de = b.de ? `${String(b.de)}T00:00:00-03:00` : null;
      const ate = b.ate ? `${String(b.ate)}T23:59:59-03:00` : null;
      let q = supabase.from('cards').select('*').eq('unit_id', unitId).eq('departamento', dep).eq('status', 'resolvido');
      if (de) q = q.gte('resolvido_em', de);
      if (ate) q = q.lte('resolvido_em', ate);
      const { data } = await q.order('resolvido_em', { ascending: false }).limit(300);
      return res.status(200).json({ ok: true, cards: data || [] });
    }

    if (acao === 'card_criar') {
      const cod = b.cod_alu ? String(b.cod_alu) : null;
      const linha = {
        unit_id: unitId, departamento: dep, cod_alu: cod,
        nome_aluno: b.nome_aluno || null, nome_responsavel: b.nome_responsavel || null, telefone: b.telefone || null,
        titulo: String(b.titulo || 'Atendimento').slice(0, 200), descricao: b.descricao || null,
        status: 'novo', prioridade: b.prioridade || 'normal',
        responsavel_id: b.responsavel_id || null, prazo: b.prazo || null,
        canal_origem: b.canal_origem || 'presencial', criado_por: eu.id
      };
      const { data, error } = await supabase.from('cards').insert(linha).select('*').single();
      if (error) return res.status(400).json({ erro: 'falha_criar', mensagem: error.message });
      await evento(data.id, unitId, dep, 'sistema', 'Card criado', eu);
      return res.status(200).json({ ok: true, card: data });
    }

    if (acao === 'card_mover') {
      const status = String(b.status || 'novo');
      const patch = { status, resolvido_em: status === 'resolvido' ? new Date().toISOString() : null };
      const { data } = await supabase.from('cards').update(patch).eq('id', b.card_id).eq('unit_id', unitId).select('*').single();
      await evento(b.card_id, unitId, dep, 'status', `Status: ${rotuloStatus(status)}`, eu);
      if (status === 'resolvido' && data?.cod_alu) await informativo(unitId, data.cod_alu, `Atendimento finalizado — ${data.titulo}.`);
      return res.status(200).json({ ok: true, card: data });
    }

    if (acao === 'card_atualizar') {
      const patch = {};
      for (const k of ['titulo', 'descricao', 'prioridade', 'responsavel_id', 'prazo']) if (k in b) patch[k] = b[k] || null;
      const { data } = await supabase.from('cards').update(patch).eq('id', b.card_id).eq('unit_id', unitId).select('*').single();
      return res.status(200).json({ ok: true, card: data });
    }

    if (acao === 'card_evento') {
      const texto = String(b.descricao || '').slice(0, 1000);
      await evento(b.card_id, unitId, dep, b.tipo || 'nota', texto, eu);
      if (b.no_sistema) {
        const card = await cardDeB();
        if (card?.cod_alu) await informativo(unitId, card.cod_alu, `${texto} (por ${eu.nome || 'equipe'})`);
      }
      return res.status(200).json({ ok: true });
    }

    if (acao === 'card_dossie') {
      const { data: card } = await supabase.from('cards').select('*').eq('id', b.card_id).eq('unit_id', unitId).maybeSingle();
      if (!card) return res.status(404).json({ erro: 'card_nao_encontrado' });
      const { data: eventos } = await supabase.from('card_eventos').select('*').eq('card_id', card.id).order('criado_em', { ascending: false }).limit(200);
      const { data: boletos } = await supabase.from('cobrancas_asaas').select('*').eq('unit_id', unitId).eq('cod_alu', card.cod_alu || '___').order('created_at', { ascending: false }).limit(20);
      let historico = [];
      if (card.cod_alu) {
        const { data: hist } = await supabase.from('cards').select('id, departamento, titulo, status, prioridade, created_at, resolvido_em')
          .eq('unit_id', unitId).eq('cod_alu', card.cod_alu).neq('id', card.id).order('created_at', { ascending: false }).limit(50);
        historico = hist || [];
      }
      let mensagens = [];
      if (card.conversa_id) {
        const { data: msgs } = await supabase.from('mensagens').select('id, direcao, autor, texto, midia_nome, criado_em')
          .eq('conversa_id', card.conversa_id).order('criado_em', { ascending: true }).limit(100);
        mensagens = msgs || [];
      }
      return res.status(200).json({ ok: true, card, eventos: eventos || [], boletos: boletos || [], historico, mensagens });
    }

    /* ───────── Situação no sistema escolar (sob demanda — botão) ───────── */
    if (acao === 'aluno_financeiro') {
      const cod = String(b.cod_alu || '');
      if (!cod) return res.status(400).json({ erro: 'sem_aluno' });
      const hoje = hojeSP();
      const r = await ponte(unitId, 'parcelas', { cod_alus: [cod], data_referencia: hoje });
      const parcelas = (r.documentos || []).map((d) => ({
        vencimento: dataBr(d.vencimento), vencida: d.vencimento < hoje,
        valor_hoje: reais(d.valor_devido), valor_em_dia: reais(d.valor_em_dia)
      }));
      return res.status(200).json({ ok: true, parcelas });
    }

    if (acao === 'buscar_aluno') {
      const cpf = digitos(b.cpf), fone = digitos(b.telefone);
      let grupos = [];
      if (cpf.length === 11) grupos = await ponte(unitId, 'buscar_cpf', { cpf });
      else if (fone.length >= 10) grupos = await ponte(unitId, 'buscar_telefone', { telefone: fone });
      else return res.status(400).json({ erro: 'parametros', mensagem: 'Informe CPF (11 díg.) ou telefone com DDD.' });
      const out = (grupos || []).map((g) => ({
        nome_responsavel: g.nome_responsavel, cpf_responsavel: g.cpf_responsavel,
        alunos: (g.alunos || []).map((a) => ({ cod_alu: a.cod_alu, nome: a.nome, ativo: a.ativo, telefone: g.telefone || null }))
      }));
      return res.status(200).json({ ok: true, grupos: out });
    }

    /* ───────── Agenda / POPs ───────── */
    if (acao === 'agenda') {
      await gerarExecucoes(unitId, dep);
      return res.status(200).json({ ok: true, execucoes: await execucoesDoPeriodo(unitId, dep) });
    }

    if (acao === 'exec_atualizar') {
      const patch = {};
      for (const k of ['status', 'observacao', 'evidencia_url', 'responsavel_id', 'data_prevista', 'hora_prevista', 'prazo']) if (k in b) patch[k] = b[k] || null;
      if (patch.status === 'feito') { patch.concluido_em = new Date().toISOString(); patch.concluido_por = eu.id; }
      if (patch.status && patch.status !== 'feito') { patch.concluido_em = null; patch.concluido_por = null; }
      const { data } = await supabase.from('pop_execucoes').update(patch).eq('id', b.exec_id).eq('unit_id', unitId).select('*').single();
      return res.status(200).json({ ok: true, execucao: data });
    }

    if (acao === 'pops_listar') {
      const { data } = await supabase.from('pops').select('*').eq('unit_id', unitId).eq('departamento', dep).eq('ativo', true).order('ordem');
      return res.status(200).json({ ok: true, pops: data || [] });
    }

    /* ───────── Admin: catálogo de POPs ───────── */
    const adminPop = eu.papel === 'master' || (eu.papel === 'admin' && eu.unit_id === unitId);
    if (acao === 'pops_admin') {
      if (!adminPop) return res.status(403).json({ erro: 'sem_permissao' });
      const { data } = await supabase.from('pops').select('*').eq('unit_id', unitId).eq('departamento', dep).order('ordem');
      return res.status(200).json({ ok: true, pops: data || [] });
    }
    if (acao === 'pop_salvar') {
      if (!adminPop) return res.status(403).json({ erro: 'sem_permissao' });
      const campos = {
        departamento: dep,
        titulo: String(b.titulo || '').slice(0, 200), procedimento: b.procedimento || null,
        frequencia: b.frequencia || 'mensal', dia_do_mes: b.dia_do_mes || null,
        responsavel_sugerido: b.responsavel_sugerido || null, ordem: Number(b.ordem) || 0,
        ativo: b.ativo === false ? false : true
      };
      if (!campos.titulo) return res.status(400).json({ erro: 'titulo_obrigatorio' });
      if (b.id) {
        const { data } = await supabase.from('pops').update(campos).eq('id', b.id).eq('unit_id', unitId).select('*').single();
        return res.status(200).json({ ok: true, pop: data });
      }
      const { data } = await supabase.from('pops').insert({ unit_id: unitId, departamento: dep, ...campos }).select('*').single();
      return res.status(200).json({ ok: true, pop: data });
    }
    if (acao === 'pop_excluir') {
      if (!adminPop) return res.status(403).json({ erro: 'sem_permissao' });
      await supabase.from('pops').update({ ativo: false }).eq('id', b.id).eq('unit_id', unitId);
      return res.status(200).json({ ok: true });
    }

    if (acao === 'colaboradores') {
      return res.status(200).json({ ok: true, colaboradores: await listarColaboradores(unitId) });
    }

    /* ───────── Chaves por unidade (admin) — nunca devolve os valores ───────── */
    const adminUnidade = eu.papel === 'master' || (eu.papel === 'admin' && eu.unit_id === unitId);
    if (acao === 'segredos_status') {
      if (!adminUnidade) return res.status(403).json({ erro: 'sem_permissao' });
      const { data } = await supabase.from('unit_secrets').select('asaas_api_key, gemini_api_key, groq_api_key, wa_token, wa_waba_id, wa_app_secret, wa_verify_token').eq('unit_id', unitId).maybeSingle();
      const { data: u } = await supabase.from('units').select('wa_phone_number_id, transporte').eq('id', unitId).maybeSingle();
      return res.status(200).json({ ok: true, status: {
        asaas: !!data?.asaas_api_key, gemini: !!data?.gemini_api_key, groq: !!data?.groq_api_key,
        wa_token: !!data?.wa_token, wa_waba_id: !!data?.wa_waba_id, wa_app_secret: !!data?.wa_app_secret, wa_verify_token: !!data?.wa_verify_token,
        wa_phone_number_id: u?.wa_phone_number_id || '', transporte: u?.transporte || 'baileys'
      } });
    }
    if (acao === 'segredos_salvar') {
      if (!adminUnidade) return res.status(403).json({ erro: 'sem_permissao' });
      const limpa = (v) => String(v || '').replace(/[\r\n\s]+/g, '');
      const patch = { unit_id: unitId, updated_at: new Date().toISOString() };
      for (const [campo, col] of [
        ['asaas', 'asaas_api_key'], ['gemini', 'gemini_api_key'], ['groq', 'groq_api_key'],
        ['wa_token', 'wa_token'], ['wa_waba_id', 'wa_waba_id'], ['wa_app_secret', 'wa_app_secret'],
        ['wa_verify_token', 'wa_verify_token'], ['wa_api_version', 'wa_api_version']
      ]) {
        if (typeof b[campo] === 'string' && limpa(b[campo])) patch[col] = limpa(b[campo]);
      }
      // Copia a chave Asaas de outra unidade (server-side, sem expor o valor). Ex.: Aparecida usa a da Rio Verde.
      if (b.copiar_asaas_de) {
        const { data: fonte } = await supabase.from('unit_secrets').select('asaas_api_key').eq('unit_id', String(b.copiar_asaas_de)).maybeSingle();
        if (fonte?.asaas_api_key) patch.asaas_api_key = fonte.asaas_api_key;
        else return res.status(200).json({ ok: false, erro: 'fonte_sem_asaas', mensagem: 'A unidade de origem não tem chave Asaas.' });
      }
      // phone_number_id vai em units (não é segredo).
      const phoneId = limpa(b.wa_phone_number_id);
      if (Object.keys(patch).length <= 2 && !phoneId) return res.status(400).json({ erro: 'nada_para_salvar' });
      if (Object.keys(patch).length > 2) {
        const { error } = await supabase.from('unit_secrets').upsert(patch, { onConflict: 'unit_id' });
        if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
      }
      if (phoneId) await supabase.from('units').update({ wa_phone_number_id: phoneId }).eq('id', unitId);
      return res.status(200).json({ ok: true });
    }

    /* ───────── WhatsApp (gateway) — status público e QR via proxy (não expõe chave) ───────── */
    if (acao === 'whatsapp_status') {
      if (!adminUnidade) return res.status(403).json({ erro: 'sem_permissao' });
      if (!CFG.gatewayUrl) return res.status(200).json({ ok: true, status: 'sem_gateway' });
      try {
        const r = await fetch(`${CFG.gatewayUrl}/connect/${encodeURIComponent(unitId)}/status`, { signal: AbortSignal.timeout(8000) });
        const j = await r.json().catch(() => ({}));
        return res.status(200).json({ ok: true, status: j.status || 'desconhecido', phone: j.phone || null });
      } catch (e) {
        return res.status(200).json({ ok: true, status: 'indisponivel' });
      }
    }
    if (acao === 'whatsapp_qr') {
      if (!adminUnidade) return res.status(403).json({ erro: 'sem_permissao' });
      if (!CFG.gatewayUrl) return res.status(400).json({ erro: 'sem_gateway', mensagem: 'Gateway não configurado.' });
      try {
        const r = await fetch(`${CFG.gatewayUrl}/connect/${encodeURIComponent(unitId)}`, {
          headers: { apikey: CFG.gatewayKey || '' }, signal: AbortSignal.timeout(15000)
        });
        const html = await r.text();
        // QR tem prioridade: se há imagem data:, ainda NÃO está conectado (a página do QR também diz "Aparelhos Conectados").
        const m = html.match(/src="(data:image[^"]+)"/);
        if (m) return res.status(200).json({ ok: true, status: 'qr_ready', qr: m[1] });
        if (/Aparelho ativo/i.test(html)) {
          const tel = (html.match(/Aparelho ativo:\s*<strong>([^<]+)</) || [])[1] || null;
          return res.status(200).json({ ok: true, status: 'connected', phone: tel });
        }
        return res.status(200).json({ ok: true, status: 'preparando', qr: null });
      } catch (e) {
        return res.status(502).json({ erro: 'gateway_indisponivel', mensagem: e.message });
      }
    }

    /* ───────── Unidades (master) ───────── */
    if (acao === 'unidades_comercial') {
      if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });
      return res.status(200).json({ ok: true, unidades: [
        { name: 'Água Boa', slug: 'agua_boa' },
        { name: 'Anápolis', slug: 'anapolis' },
        { name: 'Aparecida de Goiânia', slug: 'aparecida' },
        { name: 'Bom Jesus', slug: 'bom_jesus' },
        { name: 'Rio Verde', slug: 'rio_verde' }
      ] });
    }
    if (acao === 'unidade_criar') {
      if (eu.papel !== 'master') return res.status(403).json({ erro: 'sem_permissao' });
      const novoId = String(b.id || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const nome = String(b.name || '').trim();
      if (!novoId || !nome) return res.status(400).json({ erro: 'parametros', mensagem: 'Informe código e nome.' });
      const { data: existe } = await supabase.from('units').select('id').eq('id', novoId).maybeSingle();
      if (existe) return res.status(200).json({ ok: false, erro: 'ja_existe', mensagem: 'Já existe uma unidade com esse código.' });
      const { error } = await supabase.from('units').insert({ id: novoId, name: nome });
      if (error) return res.status(400).json({ erro: 'falha_criar', mensagem: error.message });
      await supabase.from('unit_secrets').insert({ unit_id: novoId }).then(() => {}, () => {});
      // Clona o catálogo de POPs de uma unidade modelo (padrão: rio_verde) → "um novo CRM igual".
      const tpl = String(b.template || 'rio_verde');
      const { data: pops } = await supabase.from('pops')
        .select('departamento, titulo, procedimento, frequencia, dia_do_mes, responsavel_sugerido, ordem')
        .eq('unit_id', tpl).eq('ativo', true);
      if (pops?.length) await supabase.from('pops').insert(pops.map((p) => ({ ...p, unit_id: novoId })));
      return res.status(200).json({ ok: true, id: novoId, pops_clonados: pops?.length || 0 });
    }

    if (acao === 'produtividade') {
      const [cardsR, execs] = await Promise.all([
        supabase.from('cards').select('status, prioridade, resolvido_em').eq('unit_id', unitId).eq('departamento', dep),
        execucoesDoPeriodo(unitId, dep)
      ]);
      return res.status(200).json({ ok: true, resumo: resumoDe(cardsR.data || [], execs) });
    }

    return res.status(400).json({ erro: 'acao_invalida' });
  } catch (e) {
    return res.status(500).json({ erro: e.codigo || 'erro', mensagem: e.message, detalhes: e.detalhes });
  }
}

/**
 * Dashboard da tela inicial. Só dados do CRM (Supabase) — nunca importa do banco escolar.
 * Escopo pelos módulos que o usuário tem (cada um vê do seu nível). Pedagógico em 1º lugar.
 * Filtro por período (de/ate, ISO). Pensado para carga única e leve.
 */
async function dashboard(res, eu, unitId, b) {
  // Painel da unidade: visível a TODOS da unidade (gera responsabilidade de equipe).
  // Não filtra por módulo do usuário — mostra o quadro inteiro (pedagógico + financeiro + encaminhamento).
  const deps = DEPARTAMENTOS;
  const hoje = hojeSP();
  const ate = (typeof b.ate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.ate)) ? b.ate : hoje;
  const de = (typeof b.de === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.de)) ? b.de : `${hoje.slice(0, 8)}01`;
  const dentro = (iso) => !!iso && iso.slice(0, 10) >= de && iso.slice(0, 10) <= ate;

  if (!deps.length) {
    return res.status(200).json({ ok: true, periodo: { de, ate }, deps: [], por_dep: {}, risco: null, termometro: null, fila: null, serie: [], por_colaborador: [], pendencias: [] });
  }

  const [cardsR, colabs] = await Promise.all([
    supabase.from('cards')
      .select('departamento,status,prioridade,resolvido_em,created_at,responsavel_id,cod_alu,nome_aluno,nome_responsavel,titulo')
      .eq('unit_id', unitId).in('departamento', deps),
    listarColaboradores(unitId)
  ]);
  const todos = cardsR.data || [];
  const nomeDe = new Map(colabs.map((c) => [c.id, c.nome || c.email]));

  // KPIs por departamento (abertos, alta, resolvidos no período, aguardando)
  const por_dep = {};
  for (const d of deps) {
    const cs = todos.filter((c) => c.departamento === d);
    por_dep[d] = {
      abertos: cs.filter((c) => c.status !== 'resolvido').length,
      alta: cs.filter((c) => c.status !== 'resolvido' && c.prioridade === 'alta').length,
      resolvidos_periodo: cs.filter((c) => c.status === 'resolvido' && dentro(c.resolvido_em)).length,
      aguardando: cs.filter((c) => c.status === 'aguardando').length
    };
  }

  // Risco de evasão + termômetro (só pedagógico)
  let risco = null, termometro = null;
  if (deps.includes('pedagogico')) {
    const rc = todos.filter((c) => c.departamento === 'pedagogico' && (c.status === 'risco_evasao_1' || c.status === 'risco_evasao_2'));
    risco = {
      total: rc.length,
      nivel1: rc.filter((c) => c.status === 'risco_evasao_1').length,
      nivel2: rc.filter((c) => c.status === 'risco_evasao_2').length,
      novos_periodo: rc.filter((c) => dentro(c.created_at)).length
    };
    const { data: temps } = await supabase.from('aluno_termometro').select('faixa').eq('unit_id', unitId);
    const t = { quente: 0, morno: 0, frio: 0 };
    for (const x of (temps || [])) if (t[x.faixa] != null) t[x.faixa]++;
    termometro = t;
  }

  // Agência de Emprego — totais (encaminhados/contratados no período, vagas abertas)
  let agencia_kpi = null;
  if (deps.includes('encaminhamento')) {
    const [{ data: encR }, { data: vagasR }] = await Promise.all([
      supabase.from('encaminhamentos').select('status,created_at').eq('unit_id', unitId),
      supabase.from('vagas').select('status').eq('unit_id', unitId)
    ]);
    const enc = encR || [];
    agencia_kpi = {
      encaminhados_periodo: enc.filter((e) => dentro(e.created_at)).length,
      contratados_periodo: enc.filter((e) => e.status === 'contratado' && dentro(e.created_at)).length,
      vagas_abertas: (vagasR || []).filter((v) => ['aberta', 'triagem', 'processo'].includes(v.status)).length
    };
  }

  // Fila de mensagens no período (cobrança + faltantes)
  const { data: filaR } = await supabase.from('fila_mensagens')
    .select('origem,status,enviado_em,enfileirado_em,erro,telefone,alunos,categoria')
    .eq('unit_id', unitId).gte('enfileirado_em', `${de}T00:00:00-03:00`);
  const fl = filaR || [];
  const enviada = (m, origem) => m.status === 'enviado' && dentro(m.enviado_em) && (!origem || m.origem === origem);
  const fila = {
    na_fila: fl.filter((m) => m.status === 'enfileirado' || m.status === 'agendado').length,
    enviadas_periodo: fl.filter((m) => enviada(m)).length,
    erros: fl.filter((m) => m.status === 'erro').length, // falha real de envio (cancelado guarda nota em 'erro', não conta)
    cobranca: fl.filter((m) => enviada(m, 'regua_cobranca')).length,
    faltantes: fl.filter((m) => enviada(m, 'regua_faltantes')).length
  };

  // Lista dos erros reais (status='erro') para o botão "Erros" do painel.
  const erros_lista = fl.filter((m) => m.status === 'erro')
    .map((m) => ({ origem: m.origem, categoria: m.categoria || null, telefone: m.telefone || null, alunos: m.alunos || null, erro: m.erro || null, quando: m.enfileirado_em || null }))
    .slice(0, 100);

  // Série: faltantes identificados por dia (fila da régua de faltantes, exceto cancelados).
  // Serve pra acompanhar a curva de faltantes caindo ao longo do período.
  const faltMap = {};
  for (const m of fl) {
    if (m.origem === 'regua_faltantes' && m.status !== 'cancelado' && m.enfileirado_em) {
      const d = m.enfileirado_em.slice(0, 10);
      if (d >= de && d <= ate) faltMap[d] = (faltMap[d] || 0) + 1;
    }
  }
  const serie_faltantes = Object.entries(faltMap).map(([dia, n]) => ({ dia, n })).sort((a, b) => a.dia.localeCompare(b.dia));

  // Série: resolvidos por dia (todos os deps do usuário)
  const serieMap = {};
  for (const c of todos) {
    if (c.status === 'resolvido' && dentro(c.resolvido_em)) {
      const d = c.resolvido_em.slice(0, 10);
      serieMap[d] = (serieMap[d] || 0) + 1;
    }
  }
  const serie = Object.entries(serieMap).map(([dia, n]) => ({ dia, n })).sort((a, b) => a.dia.localeCompare(b.dia));

  // Produtividade por colaborador (resolvidos no período)
  const colabMap = {};
  for (const c of todos) {
    if (c.status === 'resolvido' && dentro(c.resolvido_em) && c.responsavel_id) {
      colabMap[c.responsavel_id] = (colabMap[c.responsavel_id] || 0) + 1;
    }
  }
  const por_colaborador = Object.entries(colabMap)
    .map(([id, n]) => ({ nome: nomeDe.get(id) || '—', n }))
    .sort((a, b) => b.n - a.n).slice(0, 10);

  // Pendências do dia (acionáveis agora): aguardando aluno + risco nascido hoje
  const pendencias = [];
  for (const c of todos) {
    if (c.status === 'aguardando') {
      pendencias.push({ tipo: 'aguardando', dep: c.departamento, titulo: c.titulo, nome: c.nome_aluno || c.nome_responsavel || null, cod_alu: c.cod_alu || null });
    } else if (c.departamento === 'pedagogico' && (c.status === 'risco_evasao_1' || c.status === 'risco_evasao_2') && (c.created_at || '').slice(0, 10) === hoje) {
      pendencias.push({ tipo: 'risco_novo', dep: 'pedagogico', titulo: c.titulo, nome: c.nome_aluno || null, cod_alu: c.cod_alu || null });
    }
  }

  return res.status(200).json({
    ok: true, periodo: { de, ate }, deps, por_dep, risco, termometro, agencia_kpi, fila, erros_lista, serie, serie_faltantes, por_colaborador,
    pendencias: pendencias.slice(0, 80)
  });
}

/**
 * Agência de Emprego (fase 1B) — CRUD de empresas parceiras e vagas, por unidade.
 * Só Supabase. Encaminhamentos/ocorrência/totais ficam para a 1C.
 */
async function agencia(res, acao, unitId, b) {
  if (acao === 'agencia_inicial') {
    const [emp, vag, enc, cand] = await Promise.all([
      supabase.from('empresas_parceiras').select('*').eq('unit_id', unitId).order('nome'),
      supabase.from('vagas').select('*, empresa:empresas_parceiras(nome)').eq('unit_id', unitId).order('created_at', { ascending: false }),
      supabase.from('encaminhamentos').select('*, vaga:vagas(cargo), empresa:empresas_parceiras(nome)').eq('unit_id', unitId).order('created_at', { ascending: false }).limit(300),
      supabase.from('candidatos').select('*').eq('unit_id', unitId).order('nome')
    ]);
    return res.status(200).json({ ok: true, empresas: emp.data || [], vagas: vag.data || [], encaminhamentos: enc.data || [], candidatos: cand.data || [] });
  }

  if (acao === 'agencia_encaminhar') {
    if (!b.vaga_id) return res.status(400).json({ erro: 'sem_vaga' });
    const { data: vaga } = await supabase.from('vagas').select('id,cargo,empresa_id,status, empresa:empresas_parceiras(nome)').eq('id', b.vaga_id).eq('unit_id', unitId).maybeSingle();
    if (!vaga) return res.status(404).json({ erro: 'vaga_nao_encontrada' });
    // Regra: só vaga ABERTA recebe candidato.
    if (vaga.status !== 'aberta') return res.status(400).json({ erro: 'vaga_nao_aberta', mensagem: 'Só vagas abertas recebem candidatos. Reabra a vaga para encaminhar.' });
    const cod = b.cod_alu ? String(b.cod_alu) : null;
    const candId = b.candidato_id ? String(b.candidato_id) : null;
    const { data: enc, error } = await supabase.from('encaminhamentos').insert({
      unit_id: unitId, vaga_id: vaga.id, empresa_id: vaga.empresa_id, candidato_id: candId,
      empresa_nome: vaga.empresa?.nome || null, cargo_nome: vaga.cargo || null,
      cod_alu: cod, nome_aluno: b.nome_aluno || null, telefone: b.telefone || null, status: 'encaminhado'
    }).select('*').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    if (candId) await supabase.from('candidatos').update({ status: 'encaminhado', updated_at: new Date().toISOString() }).eq('id', candId).eq('unit_id', unitId).then(() => {}, () => {});
    if (cod) {
      await informativo(unitId, cod, `[Agência] Encaminhado para a vaga de ${vaga.cargo}${vaga.empresa?.nome ? ' na ' + vaga.empresa.nome : ''}.`);
      await supabase.from('encaminhamentos').update({ ocorrencia_em: new Date().toISOString() }).eq('id', enc.id).then(() => {}, () => {});
    }
    return res.status(200).json({ ok: true, encaminhamento: enc });
  }

  // Lançamento manual de encaminhamento histórico (antigos do sistema MULT, sem vaga no CRM).
  if (acao === 'agencia_enc_manual') {
    const candId = b.candidato_id ? String(b.candidato_id) : null;
    const empresaNome = String(b.empresa_nome || '').trim();
    if (!candId) return res.status(400).json({ erro: 'sem_candidato' });
    if (!empresaNome) return res.status(400).json({ erro: 'empresa_obrigatoria', mensagem: 'Informe a empresa.' });
    const { data: cand } = await supabase.from('candidatos').select('nome,cod_alu,telefone').eq('id', candId).eq('unit_id', unitId).maybeSingle();
    if (!cand) return res.status(404).json({ erro: 'candidato_nao_encontrado' });
    const st = ['encaminhado', 'contratado', 'nao_contratado', 'nao_compareceu'].includes(b.status) ? b.status : 'encaminhado';
    const { data, error } = await supabase.from('encaminhamentos').insert({
      unit_id: unitId, candidato_id: candId, manual: true,
      empresa_nome: empresaNome, cargo_nome: b.cargo_nome || null,
      cod_alu: cand.cod_alu || null, nome_aluno: cand.nome || null, telefone: cand.telefone || null, status: st
    }).select('*').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    return res.status(200).json({ ok: true, encaminhamento: data });
  }

  if (acao === 'agencia_enc_status') {
    const status = String(b.status || '');
    if (!['encaminhado', 'contratado', 'nao_contratado', 'nao_compareceu'].includes(status)) return res.status(400).json({ erro: 'status_invalido' });
    const patch = { status, updated_at: new Date().toISOString() };
    if ('feedback_empresa' in b) patch.feedback_empresa = b.feedback_empresa || null;
    const { data, error } = await supabase.from('encaminhamentos').update(patch).eq('id', b.id).eq('unit_id', unitId).select('*').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    if (status === 'contratado' && data?.vaga_id) {
      await supabase.from('vagas').update({ status: 'preenchida', updated_at: new Date().toISOString() }).eq('id', data.vaga_id).then(() => {}, () => {});
      if (data.cod_alu) await informativo(unitId, data.cod_alu, `[Agência] Contratado(a) na vaga encaminhada. 🎉`);
    }
    return res.status(200).json({ ok: true, encaminhamento: data });
  }

  if (acao === 'agencia_empresa_salvar') {
    const campos = {};
    for (const k of ['nome', 'razao_social', 'cnpj', 'endereco', 'bairro', 'cidade', 'uf', 'telefone', 'contato_rh', 'telefone_rh', 'email', 'status', 'observacoes']) {
      if (k in b) campos[k] = (b[k] === '' ? null : b[k]);
    }
    if (!campos.nome) return res.status(400).json({ erro: 'nome_obrigatorio' });
    if (b.id) {
      campos.updated_at = new Date().toISOString();
      const { data, error } = await supabase.from('empresas_parceiras').update(campos).eq('id', b.id).eq('unit_id', unitId).select('*').single();
      if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
      return res.status(200).json({ ok: true, empresa: data });
    }
    campos.unit_id = unitId;
    campos.origem = 'manual';
    if (!campos.status) campos.status = 'ativa';
    const { data, error } = await supabase.from('empresas_parceiras').insert(campos).select('*').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    return res.status(200).json({ ok: true, empresa: data });
  }

  if (acao === 'agencia_vaga_salvar') {
    const campos = {};
    for (const k of ['empresa_id', 'cargo', 'descricao', 'sexo', 'curso_alvo', 'requisitos', 'horario', 'beneficios', 'remuneracao', 'status', 'area', 'escolaridade_min', 'cnh_exigida']) {
      if (k in b) campos[k] = (b[k] === '' ? null : b[k]);
    }
    for (const n of ['qtd', 'qtd_disponivel', 'idade_min', 'idade_max']) {
      if (n in b) campos[n] = (b[n] === '' || b[n] == null ? null : Number(b[n]) || null);
    }
    if ('turnos' in b) campos.turnos = Array.isArray(b.turnos) ? b.turnos : [];
    if ('habilidades' in b) campos.habilidades = Array.isArray(b.habilidades) ? b.habilidades : [];
    if ('conducao_exigida' in b) campos.conducao_exigida = !!b.conducao_exigida;
    if ('experiencia' in b) campos.experiencia = !!b.experiencia;
    if (!campos.cargo) return res.status(400).json({ erro: 'cargo_obrigatorio' });
    if (b.id) {
      campos.updated_at = new Date().toISOString();
      const { data, error } = await supabase.from('vagas').update(campos).eq('id', b.id).eq('unit_id', unitId).select('*, empresa:empresas_parceiras(nome)').single();
      if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
      return res.status(200).json({ ok: true, vaga: data });
    }
    campos.unit_id = unitId;
    if (!campos.status) campos.status = 'aberta';
    const { data, error } = await supabase.from('vagas').insert(campos).select('*, empresa:empresas_parceiras(nome)').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    return res.status(200).json({ ok: true, vaga: data });
  }

  // Ficha do candidato = Solicitação de Encaminhamento digital. Parte dos campos
  // alimenta o match (área, turnos, escolaridade, CNH, condução, exp_area, habilidades);
  // o resto é cadastro/PDF.
  if (acao === 'agencia_candidato_salvar') {
    const campos = {};
    const TXT = [
      'cod_alu', 'nome', 'telefone', 'nascimento', 'sexo', 'area', 'escolaridade', 'experiencia_area', 'cnh', 'cursos_mult', 'pretensao', 'bairro', 'observacoes', 'status',
      'estado_civil', 'endereco', 'numero', 'complemento', 'cidade', 'uf', 'cep', 'email', 'recado', 'falar_com', 'conducao',
      'pai_nome', 'pai_profissao', 'mae_nome', 'mae_profissao', 'conjuge_nome', 'conjuge_profissao', 'idades_filhos',
      'estuda_curso', 'estuda_periodo', 'estuda_serie', 'escola', 'curso_complementacao', 'curso_mult_atual', 'turma', 'periodo_mult',
      'exp_area', 'habilidades_livre',
      'exp1_empresa', 'exp1_cidade', 'exp1_uf', 'exp1_fone', 'exp1_entrada', 'exp1_saida', 'exp1_cargo', 'exp1_funcoes', 'exp1_motivo', 'exp1_salario',
      'exp2_empresa', 'exp2_cidade', 'exp2_uf', 'exp2_fone', 'exp2_entrada', 'exp2_saida', 'exp2_cargo', 'exp2_funcoes', 'exp2_motivo', 'exp2_salario'
    ];
    for (const k of TXT) if (k in b) campos[k] = (b[k] === '' ? null : b[k]);
    if ('turnos' in b) campos.turnos = Array.isArray(b.turnos) ? b.turnos : [];
    if ('habilidades' in b) campos.habilidades = Array.isArray(b.habilidades) ? b.habilidades : [];
    if ('experiencia' in b) campos.experiencia = !!b.experiencia;
    if ('estuda' in b) campos.estuda = !!b.estuda;
    if ('num_filhos' in b) campos.num_filhos = (b.num_filhos === '' || b.num_filhos == null ? null : Number(b.num_filhos) || 0);
    if (!campos.nome || !String(campos.nome).trim()) return res.status(400).json({ erro: 'nome_obrigatorio' });
    if (b.id) {
      campos.updated_at = new Date().toISOString();
      const { data, error } = await supabase.from('candidatos').update(campos).eq('id', b.id).eq('unit_id', unitId).select('*').single();
      if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
      return res.status(200).json({ ok: true, candidato: data });
    }
    campos.unit_id = unitId;
    if (!campos.status) campos.status = 'ativo';
    const { data, error } = await supabase.from('candidatos').insert(campos).select('*').single();
    if (error) return res.status(400).json({ erro: 'falha', mensagem: error.message });
    return res.status(200).json({ ok: true, candidato: data });
  }

  // Match candidato × vaga (Etapa 2): ranking por coincidência de critérios.
  // Roda 100% no Supabase pedagógico — não toca a escola/ponte.
  if (acao === 'agencia_match') {
    if (!b.vaga_id) return res.status(400).json({ erro: 'sem_vaga' });
    const { data: vaga } = await supabase.from('vagas').select('*, empresa:empresas_parceiras(nome)').eq('id', b.vaga_id).eq('unit_id', unitId).maybeSingle();
    if (!vaga) return res.status(404).json({ erro: 'vaga_nao_encontrada' });
    const { data: cands } = await supabase.from('candidatos').select('*').eq('unit_id', unitId).neq('status', 'inativo');
    const ranking = (cands || [])
      .map((c) => ({ candidato: c, ...pontuarCandidato(vaga, c) }))
      .sort((a, b2) => (b2.score - a.score) || String(a.candidato.nome).localeCompare(String(b2.candidato.nome)));
    return res.status(200).json({ ok: true, vaga, max: maxPossivelVaga(vaga), ranking });
  }

  return res.status(400).json({ erro: 'acao_invalida' });
}

// ---- Match: dicionário e pontuação (mesma lógica do "quem bate mais sobe") ----
const ORDEM_ESCOLARIDADE = ['Fundamental', 'Médio incompleto', 'Médio completo', 'Técnico', 'Superior incompleto', 'Superior completo'];
function idadeDeNascimento(nasc) {
  if (!nasc) return null;
  const d = new Date(String(nasc) + 'T12:00:00'); if (isNaN(+d)) return null;
  const h = new Date(); let a = h.getFullYear() - d.getFullYear();
  const m = h.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && h.getDate() < d.getDate())) a--;
  return a;
}
// Soma máxima possível: só conta os critérios que a VAGA de fato definiu.
function maxPossivelVaga(v) {
  let m = 0;
  if (v.area) m += 3;
  if (Array.isArray(v.turnos) && v.turnos.length) m += 3;
  if (v.curso_alvo) m += 3;
  if (v.escolaridade_min) m += 2;
  if (v.experiencia) m += 2;
  if (v.cnh_exigida && v.cnh_exigida !== 'Não tem') m += 2;
  if (v.conducao_exigida) m += 2;
  if (v.area) m += 3; // experiência NA ÁREA (sinal separado do match de área)
  if (Array.isArray(v.habilidades) && v.habilidades.length) m += 3; // teto de habilidades
  if (v.idade_min || v.idade_max) m += 1;
  if (v.sexo && v.sexo !== 'A') m += 1;
  return m;
}
function pontuarCandidato(v, c) {
  let score = 0; const ok = []; const alertas = [];
  if (v.area && c.area && v.area === c.area) { score += 3; ok.push('Área'); }
  const vt = Array.isArray(v.turnos) ? v.turnos : [];
  const ct = Array.isArray(c.turnos) ? c.turnos : [];
  if (vt.length && ct.length && vt.some((t) => ct.includes(t))) { score += 3; ok.push('Turno'); }
  if (v.curso_alvo && c.cursos_mult && String(c.cursos_mult).toLowerCase().includes(String(v.curso_alvo).toLowerCase())) { score += 3; ok.push('Curso MULT'); }
  if (v.escolaridade_min) {
    const rv = ORDEM_ESCOLARIDADE.indexOf(v.escolaridade_min);
    const rc = c.escolaridade ? ORDEM_ESCOLARIDADE.indexOf(c.escolaridade) : -1;
    if (rc >= 0 && rv >= 0 && rc >= rv) { score += 2; ok.push('Escolaridade'); }
    else if (rc >= 0 && rv >= 0) alertas.push('Escolaridade abaixo');
    else alertas.push('Escolaridade não informada');
  }
  if (v.experiencia) { if (c.experiencia) { score += 2; ok.push('Experiência'); } else alertas.push('Sem experiência'); }
  if (v.cnh_exigida && v.cnh_exigida !== 'Não tem') {
    const req = String(v.cnh_exigida); const cc = String(c.cnh || '');
    if (cc && cc !== 'Não tem' && cc.includes(req)) { score += 2; ok.push('CNH'); }
    else alertas.push('CNH ' + req + ' exigida');
  }
  const idade = idadeDeNascimento(c.nascimento);
  if (v.idade_min || v.idade_max) {
    if (idade != null) {
      const okMin = v.idade_min ? idade >= v.idade_min : true;
      const okMax = v.idade_max ? idade <= v.idade_max : true;
      if (okMin && okMax) { score += 1; ok.push('Idade'); } else alertas.push('Fora da faixa etária');
    } else alertas.push('Idade não informada');
  }
  if (v.sexo && v.sexo !== 'A' && c.sexo) { if (v.sexo === c.sexo) { score += 1; ok.push('Sexo'); } else alertas.push('Perfil de sexo diferente'); }
  // Condução própria
  if (v.conducao_exigida) {
    const cc = String(c.conducao || '');
    if (cc && cc !== 'nao') { score += 2; ok.push('Condução própria'); } else alertas.push('Exige condução própria');
  }
  // Experiência na mesma área (cargo/ramo anterior = sinal forte)
  if (v.area && c.exp_area && v.area === c.exp_area) { score += 3; ok.push('Experiência na área'); }
  // Habilidades em comum (1 por tag, teto 3)
  const vh = Array.isArray(v.habilidades) ? v.habilidades : [];
  const ch = Array.isArray(c.habilidades) ? c.habilidades : [];
  if (vh.length && ch.length) {
    const inter = vh.filter((h) => ch.includes(h));
    if (inter.length) { score += Math.min(3, inter.length); ok.push('Habilidades (' + inter.length + ')'); }
  }
  return { score, ok, alertas, idade };
}

function rotuloStatus(s) {
  return { novo: 'Novo', andamento: 'Em andamento', aguardando: 'Aguardando aluno', resolvido: 'Finalizado' }[s] || s;
}
async function evento(cardId, unitId, dep, tipo, descricao, eu) {
  await supabase.from('card_eventos').insert({
    card_id: cardId, unit_id: unitId, departamento: dep, tipo, descricao,
    autor_id: eu?.id || null, autor_nome: eu?.nome || null
  });
  await supabase.from('cards').update({ updated_at: new Date().toISOString() }).eq('id', cardId);
}
