// Mapa régua (categoria) -> template aprovado da WhatsApp Cloud API.
// Usado SÓ quando a unidade está em transporte='cloud' e o envio é proativo (fora da janela
// de 24h), onde a Meta exige template. Dentro de 24h o agente responde com texto livre.
//
// IMPORTANTE: a ORDEM dos params aqui tem que bater com a ordem das variáveis {{1}},{{2}}...
// dos templates submetidos no Gerenciador do WhatsApp. Ajustar junto quando um template mudar.
//
// Templates submetidos (UTILITY, pt_BR):
//  - lembrete_aula      {{1}}aluno {{2}}curso {{3}}dia_semana {{4}}horario {{5}}turma
//  - pre_vencimento     {{1}}responsavel {{2}}aluno {{3}}vencimento   (cob-3)
//  - vencimento_hoje    {{1}}responsavel {{2}}aluno {{3}}vencimento   (cob0)
//  - cobranca_atraso    {{1}}responsavel {{2}}aluno {{3}}vencimento   (cob1..cob120)
//  - faltante_aviso     {{1}}aluno {{2}}curso                        (falta1 / justificada)
//  - faltante_consecutivo {{1}}aluno {{2}}curso                      (consec2 / consec3)
// Boletim e broadcast não têm template fixo (corpo dinâmico / marketing) — tratados à parte.

const MAPA = {
  lembrete_aula: { nome: 'lembrete_aula', idioma: 'pt_BR', params: ['aluno', 'curso', 'dia_semana', 'horario', 'turma'] },

  'cob-3': { nome: 'pre_vencimento', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob0: { nome: 'vencimento_hoje', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob1: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob7: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob15: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob30: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob45: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob60: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob75: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob90: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob105: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },
  cob120: { nome: 'cobranca_atraso', idioma: 'pt_BR', params: ['responsavel', 'aluno', 'vencimento'] },

  falta1: { nome: 'faltante_aviso', idioma: 'pt_BR', params: ['aluno', 'curso'] },
  justificada: { nome: 'faltante_aviso', idioma: 'pt_BR', params: ['aluno', 'curso'] },
  consec2: { nome: 'faltante_consecutivo', idioma: 'pt_BR', params: ['aluno', 'curso'] },
  consec3: { nome: 'faltante_consecutivo', idioma: 'pt_BR', params: ['aluno', 'curso'] }
};

// Parâmetro de template não pode ter quebra de linha nem +4 espaços; vazio quebra a aprovação.
function limparParam(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s || '-';
}

/** Resolve a categoria da régua -> { nome, idioma, componentes } pronto p/ cloudEnviarTemplate.
 *  Retorna null quando não há template mapeado (ex.: boletim, broadcast) — o chamador decide o fallback. */
export function templatePara(categoria, vars = {}) {
  const def = MAPA[String(categoria || '')];
  if (!def) return null;
  const parameters = def.params.map((nome) => ({ type: 'text', text: limparParam(vars[nome]) }));
  return {
    nome: def.nome,
    idioma: def.idioma,
    componentes: parameters.length ? [{ type: 'body', parameters }] : []
  };
}

export function temTemplate(categoria) {
  return !!MAPA[String(categoria || '')];
}

// Definições completas para CRIAR os templates na Meta (Graph API). A ordem dos exemplos
// segue a ordem das variáveis {{1}},{{2}}... do corpo. 6 templates únicos (os cobX usam
// 'cobranca_atraso'; falta1/justificada usam 'faltante_aviso'; consec2/3 'faltante_consecutivo').
export const TEMPLATES_DEF = [
  { nome: 'lembrete_aula', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Oi, {{1}}! 😊 Lembrete da sua aula de {{2}}: {{3}} às {{4}} (turma {{5}}). Te esperamos! Se não puder vir, é só responder aqui. 💙',
    exemplos: ['João', 'Informática', 'quinta-feira', '19h', '004INF'] },
  { nome: 'pre_vencimento', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Olá, {{1}}! Lembrete: a mensalidade de {{2}} vence em {{3}}. Para receber o PIX ou o boleto, responda BOLETO ou PIX. Se já pagou, envie o comprovante por aqui. — MULT Profissões',
    exemplos: ['Maria', 'João', '10/01/2027'] },
  { nome: 'vencimento_hoje', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Olá, {{1}}! A mensalidade de {{2}} vence hoje ({{3}}). Para pagar agora, responda BOLETO ou PIX. Se já pagou, envie o comprovante por aqui. — MULT Profissões',
    exemplos: ['Maria', 'João', '01/01/2027'] },
  { nome: 'cobranca_atraso', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Olá, {{1}}! Consta em aberto a mensalidade de {{2}}, com vencimento em {{3}}. Para regularizar com PIX ou boleto, responda BOLETO ou PIX. Se já pagou, desconsidere e envie o comprovante. — MULT Profissões',
    exemplos: ['Maria', 'João', '10/12/2026'] },
  { nome: 'faltante_aviso', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Oi, {{1}}! Sentimos sua falta na aula de {{2}}. Está tudo bem? Para organizar sua reposição e não ficar pra trás, é só responder por aqui. — MULT Profissões',
    exemplos: ['João', 'Informática'] },
  { nome: 'faltante_consecutivo', categoria: 'UTILITY', idioma: 'pt_BR',
    corpo: 'Olá, {{1}}! Identificamos faltas seguidas em {{2}}. Para manter sua matrícula e seu certificado em dia, precisamos organizar suas reposições. Responda por aqui que a gente te ajuda. — MULT Profissões',
    exemplos: ['João', 'Informática'] }
];
