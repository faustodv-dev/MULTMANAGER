import { supabase, reais, dataBr, hojeSP, digitos, registrar } from './base.js';
import { ponte } from './ponte.js';
import { enviarWhatsapp } from './gateway.js';
import { enfileirar, agendadoParaHoje } from './fila.js';

/**
 * Régua de cobrança (disparo automático e manual de mensagens no WhatsApp).
 * O envio é fire-and-forget: o gateway enfileira e humaniza (digitação + espaçamento),
 * então o chip fica protegido e a função não trava esperando entrega.
 * Variáveis dos textos: {responsavel} {aluno} {valor} {vencimento}
 */

export const STATUS_CANONICOS = ['Ativo', 'Desistente', 'Rescindido', 'Trancado', 'Formado'];

export const REGUA_PADRAO = {
  ativa: false,
  horario: 9,
  pula_domingo: true,
  statuses: ['Ativo'],
  via_fila: false, // false = envio direto (atual); true = enfileira e o gateway envia (hora real + ocorrência)
  passos: [
    { offset: -3, ativo: true, texto: "Olá, **{responsavel}**! Tudo bem? Esta é uma **notificação automática** 😊\n\nPassando para lembrar que a mensalidade do(a) aluno(a) **{aluno}** vence no próximo dia **{vencimento}**.\n\nAproveite para garantir o seu **desconto especial de pontualidade** realizando o pagamento até a data de vencimento! 🌟\n\n💳 **Para confirmar o valor com desconto e receber o código PIX ou o boleto bancário, responda: BOLETO ou PIX**\n\n📲 *Após o pagamento, envie o comprovante por aqui.* 🕐 **Atendimento:** das 07h30 às 21h00 *Se já realizou o pagamento, nos envie o comprovante por gentileza." },
    { offset: 0, ativo: true, texto: "Olá, **{responsavel}**! Tudo bem? Esta é uma **notificação automática**😉\n\nLembramos que a mensalidade do(a) aluno(a) **{aluno}** vence **hoje ({vencimento})**!\n\nHoje é o último dia para aproveitar o benefício do seu **desconto de pontualidade**! Não deixe para depois. 🚀\n\n💳 **Deseja pagar agora? Responda BOLETO ou PIX que já te envio a chave e o código na hora!**\n\n📲 *Após o pagamento, envie o comprovante por aqui.* 🕐 **Atendimento:** das 07h30 às 21h00 *Se já pagou hoje, desconsidere e nos envie o comprovante para baixa imediata.*\n\n💬 **MULT Profissões**" },
    { offset: 1, ativo: true, texto: "Olá, **{responsavel}**! Tudo bem? Esta é uma **notificação automática**\n\nNotamos em nosso sistema que a parcela de **{aluno}**, com vencimento em **{vencimento}**, ainda esta em aberto.\n\nSabemos que a correria do dia a dia traz imprevistos! Queremos te ajudar a manter tudo em ordem. 🙂\n\n💳 **Para conferir o valor atualizado e receber a segunda via com QR Code PIX ou código de barras, responda: BOLETO ou PIX**\n\n📲 **Após o pagamento, envie o comprovante pra gente neste WHATSAPP** 🕐 **Atendimento:** das 07h30 às 21h00 *Se o pagamento já foi realizado, nos encaminhe o comprovante." },
    { offset: 7, ativo: true, texto: "Olá, **{responsavel}**! Tudo bem?\n\nEsta é uma **notificação automática** do setor administrativo da **MULT Profissões** referente ao(à) aluno(a) **{aluno}**.\n\nConstatamos que a mensalidade vencida em **{vencimento}** ainda não teve baixa registrada em nosso sistema. Nosso objetivo é facilitar para você manter a qualificação em dia sem acúmulo de parcelas!\n\n💳 **Para confirmar o valor e receber o PIX ou o boleto para pagamento online, responda: BOLETO ou PIX**\n\n📲 **Após o pagamento, envie o comprovante pra gente neste WHATSAPP** 🕐 **Atendimento:** das 07h30 às 21h00 *" },
    { offset: 15, ativo: true, texto: "Olá, **{responsavel}**! Tudo bem?\n\nEsta é uma **mensagem automática** do setor financeiro da **MULT Profissões** referente ao(à) aluno(a) **{aluno}**.\n\nIdentificamos que a parcela com vencimento em **{vencimento}** continua pendente em seu cadastro. Pedimos a sua atenção especial para regularizarmos essa pendência e evitar juros e multa.\n\n💳 **Para consultar o saldo e receber o link do PIX ou boleto bancário, responda: BOLETO ou PIX**\n\n📲 **Após o pagamento, envie o comprovante pra gente neste por aqui mesmo" },
    { offset: 30, ativo: true, texto: "Olá, **{responsavel}**.\n\nEntramos em contato em caráter de **atenção prioritária** a respeito do cadastro do(a) aluno(a) **{aluno}**.\n\nA parcela com vencimento em **{vencimento}** está pendente há 30 dias. Precisamos regularizar essa situação com urgência para manter a matrícula ativa.\n\nValorizamos muito o aprendizado de **{aluno}** e queremos encontrar a melhor saída para você!\n\n💳 **Para receber o boleto/PIX atualizado ou solicitar uma proposta de acordo com a nossa equipe financeira, responda: BOLETO ou ACORDO" }
  ]
};

export function rotuloOffset(o) {
  const n = Math.abs(Number(o));
  if (o < 0) return `${n} dia${n > 1 ? 's' : ''} antes de vencer`;
  if (o === 0) return 'no dia do vencimento';
  return `${n} dia${n > 1 ? 's' : ''} depois de vencer`;
}

export function mesclarRegua(salva) {
  const base = JSON.parse(JSON.stringify(REGUA_PADRAO));
  if (!salva || typeof salva !== 'object') return base;
  const salvos = Array.isArray(salva.passos) ? salva.passos : [];
  const porOffset = new Map(salvos.map((p) => [Number(p.offset), p]));
  const passos = base.passos.map((p) => {
    const s = porOffset.get(p.offset);
    return s ? { offset: p.offset, ativo: s.ativo !== false, texto: String(s.texto || p.texto) } : p;
  });
  for (const s of salvos) {
    const off = Number(s.offset);
    if (Number.isInteger(off) && !base.passos.some((p) => p.offset === off) && s.texto) {
      passos.push({ offset: off, ativo: s.ativo !== false, texto: String(s.texto) });
    }
  }
  passos.sort((a, b) => a.offset - b.offset);
  let statuses = Array.isArray(salva.statuses) ? salva.statuses.map((x) => String(x).trim()).filter(Boolean) : [];
  if (!statuses.length) statuses = [...base.statuses];
  return {
    ativa: salva.ativa === true,
    horario: Number.isInteger(salva.horario) ? Math.min(23, Math.max(0, salva.horario)) : base.horario,
    pula_domingo: salva.pula_domingo !== false,
    via_fila: salva.via_fila === true,
    statuses,
    passos
  };
}

export async function reguaDaUnidade(unitId) {
  const { data } = await supabase.from('units').select('regua').eq('id', unitId).maybeSingle();
  return mesclarRegua(data?.regua);
}

function somaDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00-03:00`);
  d.setDate(d.getDate() + dias);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(d));
}

/** Hash curto e estável de um texto (djb2), p/ compor a chave de campanhas personalizadas. */
function hashCurto(s) {
  let h = 5381;
  const t = String(s || '');
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
  return h.toString(36).slice(0, 8);
}

const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0]?.toLowerCase().replace(/^./, (c) => c.toUpperCase()) || '';

export function nomesAlunos(lista) {
  const nomes = [...new Set((lista || []).map((n) => primeiroNome(n)).filter(Boolean))];
  if (nomes.length <= 2) return nomes.join(' e ');
  return `${nomes.slice(0, 2).join(', ')} e mais ${nomes.length - 2}`;
}

export function preencher(texto, vars) {
  return String(texto || '').replace(/\{(responsavel|aluno|valor|vencimento)\}/g, (_, k) => (vars[k] ?? ''));
}

export function preencherDemo(texto) {
  return preencher(texto, { responsavel: 'Maria', aluno: 'João', valor: 'R$ 150,00', vencimento: dataBr(hojeSP()) });
}

const MAX_POR_EXECUCAO = 250; // teto de segurança por chamada (cabe no limite da Vercel)

/**
 * Processa uma lista já agrupada (um grupo = uma mensagem por responsável).
 * Pré-carrega os já-enviados e os boletos ativos (2 consultas) para rodar rápido;
 * o índice único (unit_id, chave) é a garantia final contra duplicidade.
 * Envia fire-and-forget (o gateway humaniza). Retorna o relatório.
 */
async function processarGrupos(unitId, gruposMap, origem, { viaFila = false, horario = 9 } = {}) {
  const grupos = [...gruposMap.values()];
  const resumo = { total: grupos.length, enviados: 0, pulados: 0, erros: 0, limitado: false, via_fila: !!viaFila, erros_detalhe: [] };
  if (!grupos.length) return resumo;
  const filaItens = [];
  const agendado = agendadoParaHoje(horario);

  // Pré-carrega já-enviados (por chave) e boletos ativos (por cod_par)
  const chaves = grupos.map((g) => g.chave);
  const enviadosSet = new Set();
  for (let i = 0; i < chaves.length; i += 200) {
    const { data } = await supabase.from('regua_envios').select('chave').eq('unit_id', unitId).in('chave', chaves.slice(i, i + 200));
    (data || []).forEach((r) => enviadosSet.add(r.chave));
  }
  const { data: cobr } = await supabase.from('cobrancas_asaas').select('cod_pars').eq('unit_id', unitId).in('status', ['pendente', 'recebido']);
  const boletoSet = new Set();
  (cobr || []).forEach((c) => (c.cod_pars || []).forEach((p) => boletoSet.add(Number(p))));

  const registros = [];
  let processados = 0;
  for (const g of grupos) {
    if (processados >= MAX_POR_EXECUCAO) { resumo.limitado = true; break; }
    if (enviadosSet.has(g.chave)) { resumo.pulados++; continue; }
    processados++;
    const alunosTxt = nomesAlunos(g._alunos);
    const baseReg = {
      unit_id: unitId, chave: g.chave, offset_dias: g.passo.offset, vencimento: g.vencimento || null,
      telefone: digitos(g.telefone), cod_pars: g.cod_pars, alunos: alunosTxt, valor_centavos: g.valor, origem
    };
    if (g.cod_pars.some((p) => boletoSet.has(Number(p)))) {
      resumo.pulados++;
      registros.push({ ...baseReg, status: 'pulado_boleto_ativo' });
      continue;
    }
    const categoriaFila = g.passo.custom ? 'cobmanual' : `cob${g.passo.offset}`;
    const texto = preencher(g.passo.texto, {
      responsavel: primeiroNome(g.responsavel) || 'tudo bem', aluno: alunosTxt, valor: reais(g.valor), vencimento: dataBr(g.vencimento)
    });
    if (viaFila) {
      // Enfileira: o gateway envia no horário da unidade, grava a hora REAL e dispara a ocorrência.
      filaItens.push({
        telefone: g.telefone, texto, origem: 'regua_cobranca', categoria: categoriaFila,
        prioridade: 5, agendado_para: agendado, chave: `cob|${g.chave}`,
        cod_alu: g.cod_alu, alunos: alunosTxt,
        vars: { responsavel: primeiroNome(g.responsavel) || '', aluno: alunosTxt, vencimento: dataBr(g.vencimento) },
        metadata: { matricula: g.matricula || '', offset: g.passo.offset, valor: g.valor, vencimento: g.vencimento || null }
      });
      resumo.enviados++;
      registros.push({ ...baseReg, status: 'enfileirado' });
    } else {
      const env = await enviarWhatsapp(unitId, g.telefone, texto, { conversaId: null, aguardarEntrega: false });
      if (env.ok || env.status === 'simulado') {
        resumo.enviados++;
        registros.push({ ...baseReg, status: env.status === 'simulado' ? 'simulado' : 'enviado' });
      } else {
        resumo.erros++;
        if (resumo.erros_detalhe.length < 50) resumo.erros_detalhe.push({ telefone: digitos(g.telefone), aluno: alunosTxt, erro: env.erro || 'falha no envio' });
      }
    }
  }
  if (viaFila && filaItens.length) await enfileirar(unitId, filaItens);
  if (registros.length) {
    await supabase.from('regua_envios').upsert(registros, { onConflict: 'unit_id,chave', ignoreDuplicates: true }).then(() => {}, () => {});
  }
  await registrar('regua', origem === 'manual' ? 'manual' : 'disparo', resumo.erros === 0, { unitId, detalhe: { total: resumo.total, enviados: resumo.enviados, pulados: resumo.pulados, erros: resumo.erros, limitado: resumo.limitado } });
  return resumo;
}

/** Monta os grupos (uma msg por responsável) a partir da carteira. escolherPasso(parcela)->passo ou null. */
function agrupar(carteira, escolherPasso, chaveDe) {
  const grupos = new Map();
  for (const p of carteira) {
    const passo = escolherPasso(p);
    if (!passo) continue;
    const tel = digitos(p.telefone);
    const chave = chaveDe(passo, p, tel);
    if (!grupos.has(chave)) grupos.set(chave, { chave, passo, telefone: p.telefone, vencimento: p.vencimento, responsavel: p.nome_responsavel || '', _alunos: [], cod_pars: [], valor: 0, cod_alu: p.cod_alu || null, matricula: p.num_matricula || '' });
    const g = grupos.get(chave);
    g._alunos.push(p.nome_aluno); g.cod_pars.push(p.cod_par); g.valor += Number(p.valor || 0);
    if (p.vencimento && (!g.vencimento || p.vencimento < g.vencimento)) g.vencimento = p.vencimento;
    if (!g.responsavel && p.nome_responsavel) g.responsavel = p.nome_responsavel;
  }
  return grupos;
}

/** Disparo AUTOMÁTICO de uma unidade. */
export async function processarReguaUnidade(unitId, { forcar = false } = {}) {
  const regua = await reguaDaUnidade(unitId);
  if (!regua.ativa && !forcar) return { unit_id: unitId, total: 0, enviados: 0, pulados: 0, erros: 0, pulou: 'inativa' };
  const passos = regua.passos.filter((p) => p.ativo);
  if (!passos.length) return { unit_id: unitId, total: 0, enviados: 0, pulados: 0, erros: 0, pulou: 'sem_passos' };

  const hoje = hojeSP();
  const TOL = 2;             // janela de tolerância: cobre até 2 dias de disparo perdido (cron/queda)
  const RECORRENTE_ATE = 120; // depois dos 30 dias, repete o texto do passo 30 a cada 15 dias até aqui

  // Marcos (dias em relação ao vencimento) → passo (texto) a usar. Além dos passos configurados,
  // se o passo de 30 dias estiver ativo, cria marcos recorrentes 45, 60, … até RECORRENTE_ATE
  // reaproveitando o MESMO texto do passo 30 (devedor não some após 30 dias — item aprovado).
  const passo30 = passos.find((p) => Number(p.offset) === 30) || null;
  const marcos = new Map();
  for (const p of passos) marcos.set(Number(p.offset), p);
  if (passo30) for (let m = 45; m <= RECORRENTE_ATE; m += 15) if (!marcos.has(m)) marcos.set(m, passo30);

  // Mapa vencimento(ISO) → passo sintético { offset: marco, texto }. Cada marco aceita uma
  // janela de TOL dias "atrasados" no disparo (vencimentos um pouco mais antigos); em sobreposição,
  // vence o MAIOR marco (o mais atrasado). A chave de envio inclui o vencimento, então a MESMA
  // mensagem nunca sai duas vezes para a mesma parcela, mesmo caindo em vários dias da janela (#3).
  const porData = new Map();
  for (const m of [...marcos.keys()].sort((a, b) => a - b)) {
    const base = marcos.get(m);
    for (let i = 0; i <= TOL; i++) porData.set(somaDias(hoje, -m - i), { offset: m, texto: base.texto, ativo: true });
  }

  let carteira;
  try {
    carteira = await ponte(unitId, 'carteira', { datas: [...porData.keys()], statuses: regua.statuses }, { timeoutMs: 40000 });
  } catch (e) {
    await registrar('regua', 'carteira_erro', false, { unitId, detalhe: { erro: e.message } });
    return { unit_id: unitId, total: 0, enviados: 0, pulados: 0, erros: 1, erro: e.codigo || e.message };
  }
  carteira = (carteira || []).filter((p) => p.telefone && digitos(p.telefone).length >= 10);
  const grupos = agrupar(carteira, (p) => porData.get(p.vencimento), (passo, p, tel) => `${passo.offset}|${p.vencimento}|${tel}`);
  const r = await processarGrupos(unitId, grupos, 'auto', { viaFila: regua.via_fila, horario: regua.horario });
  return { unit_id: unitId, ...r };
}

/** Prévia do disparo MANUAL: quantos responsáveis/parcelas entram, sem enviar nada. */
export async function previaManual(unitId, { de, ate, statuses }) {
  const carteira = await ponte(unitId, 'carteira', { de, ate, statuses }, { timeoutMs: 40000 });
  const comTel = (carteira || []).filter((p) => p.telefone && digitos(p.telefone).length >= 10);
  const tels = new Set(comTel.map((p) => digitos(p.telefone)));
  return {
    responsaveis: tels.size,
    parcelas: comTel.length,
    sem_telefone: (carteira || []).length - comTel.length,
    valor_total: comTel.reduce((s, p) => s + Number(p.valor || 0), 0)
  };
}

/**
 * Disparo MANUAL com relatório (job). Enfileira todos (lotes geridos pelo gateway),
 * grava um regua_jobs com o resultado e devolve o relatório.
 */
export async function dispararManual(unitId, { de, ate, statuses, offset, textoCustom = null, criadoPor = null }) {
  const regua = await reguaDaUnidade(unitId);
  const custom = typeof textoCustom === 'string' && textoCustom.trim().length > 0;
  // Campanha personalizada ("Outra"): passo sintético com o texto digitado; as variáveis
  // {responsavel} {aluno} {valor} {vencimento} continuam funcionando (preencher em processarGrupos).
  const passo = custom
    ? { offset: null, texto: textoCustom.trim().slice(0, 4000), ativo: true, custom: true }
    : (regua.passos.find((p) => Number(p.offset) === Number(offset)) || regua.passos[0]);

  const { data: job } = await supabase.from('regua_jobs').insert({
    unit_id: unitId, criado_por: criadoPor, tipo: 'manual',
    params: { de, ate, offset: custom ? 'custom' : passo.offset, statuses, custom }, status: 'processando'
  }).select('id').single();
  const jobId = job?.id || null;

  // Chave anti-duplicidade: no custom inclui um hash do texto — o MESMO texto no MESMO
  // período não reenvia, mas um texto DIFERENTE pode ser disparado para as mesmas pessoas.
  const chaveDe = custom
    ? (_passo, _p, tel) => `MC|${tel}|${de}|${ate}|${hashCurto(passo.texto)}`
    : (_passo, _p, tel) => `M|${tel}|${passo.offset}|${de}|${ate}`;

  let resumo;
  try {
    const carteira = await ponte(unitId, 'carteira', { de, ate, statuses }, { timeoutMs: 40000 });
    const lista = (carteira || []).filter((p) => p.telefone && digitos(p.telefone).length >= 10);
    const grupos = agrupar(lista, () => passo, chaveDe);
    resumo = await processarGrupos(unitId, grupos, 'manual', { viaFila: regua.via_fila, horario: regua.horario });
  } catch (e) {
    resumo = { total: 0, enviados: 0, pulados: 0, erros: 1, limitado: false, erros_detalhe: [{ erro: e.message }] };
  }

  if (jobId) {
    await supabase.from('regua_jobs').update({
      total: resumo.total, enviados: resumo.enviados, pulados: resumo.pulados, erros: resumo.erros,
      erros_detalhe: resumo.erros_detalhe, status: resumo.limitado ? 'parcial' : (resumo.erros ? 'concluido_com_erros' : 'concluido'),
      finalizado_em: new Date().toISOString()
    }).eq('id', jobId).then(() => {}, () => {});
  }
  return { job_id: jobId, resumo };
}
