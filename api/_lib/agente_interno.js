import crypto from 'crypto';
import { agente, embutir } from './ia.js';
import { ponte } from './ponte.js';
import { digitos, supabase, podeModulo } from './base.js';

// Nome do agente interno — troca aqui numa linha se quiser outro.
export const AGENTE_NOME = 'Mia';

const hash6 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 6);
const hojeISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const hojeAAAAMMDD = () => hojeISO().replace(/-/g, '');

function systemPrompt(unidadeNome, hoje) {
  return `Você é a ${AGENTE_NOME}, assistente interna da equipe da MULT${unidadeNome ? ` (unidade ${unidadeNome})` : ''}. Fala com COLABORADORES (secretaria/coordenação), não com responsáveis. Tom profissional, direto, pt-BR, sem emoji em excesso.

Hoje é ${hoje} (use para datas relativas como "ontem", "semana passada").

CAPACIDADES ATUAIS:
1) Lançar um INFORMATIVO na ocorrência de um ou vários alunos no sistema MULT.
2) Responder dúvidas sobre os MANUAIS internos (metodologia, regras, procedimentos etc.) com consultar_manual.
3) CONSULTAR dados do MULT: dados do aluno, frequência/faltas, notas, ocorrências, situação de certificado, financeiro (parcelas em aberto), faltantes de um dia e panorama geral da unidade.
4) AÇÕES pedagógicas no MULT: justificar falta (com data) e registrar pedido de reposição, troca de turma ou alerta de evasão.
5) Consultar os DIAS e HORÁRIOS das turmas (quadro de horários da unidade) com consultar_horario_turma.
(Outras funções virão depois; se pedirem algo fora disso, diga que ainda não faz e ofereça o que faz.)

REGRA DE OURO DAS AÇÕES: tudo que GRAVA no MULT (informativo, justificar_falta, registrar_pedido_pedagogico) exige confirmação. Mostre ao usuário o que vai gravar (aluno + a informação) e só chame a ferramenta com confirmado=true DEPOIS do "sim" explícito. Para justificar falta, confirme também a DATA. Nunca grave sem confirmar.

SOBRE CONSULTAS: para dados de UM aluno (frequência, notas, financeiro, ocorrências, certificado, cadastro) você precisa do cod_alu — se o usuário der CPF, use resolver_alunos ANTES para obter o cod_alu. Para "faltantes de um dia" use faltantes_do_dia(data) e CONTE você mesmo pelo resultado. Responda com os NÚMEROS que as ferramentas retornarem — NUNCA invente dados; se a ferramenta falhar ou vier vazia, diga que não conseguiu consultar.

SOBRE DIAS E HORÁRIOS: a ponte do MULT NÃO traz o dia/horário das turmas — só a ferramenta consultar_horario_turma traz. Para dizer em que dias/horário um aluno estuda, PRIMEIRO use consultar_aluno para pegar os códigos das turmas dele (ex.: 004INF, 002AAS) e DEPOIS consultar_horario_turma com esses códigos. Se uma turma não estiver no quadro, diga que o horário dela ainda não está cadastrado no sistema — nunca invente dia ou horário.

SOBRE OS MANUAIS: quando perguntarem sobre regras, metodologia, procedimentos ou qualquer coisa que esteja nos manuais, use consultar_manual(pergunta) e responda SÓ com base nos trechos retornados, CITANDO o manual e a seção. Se os trechos não responderem, diga que não encontrou no manual — nunca invente.

COMO TRABALHAR o lançamento de informativo (siga à risca):
1. Entenda a lista. O usuário pode informar alunos por CÓDIGO (cod_alu) OU por CPF — aceite os dois. Use resolver_alunos para transformar o que ele mandou em cod_alu + nome. Um CPF pode ter mais de um aluno; nesse caso mostre todos e deixe o usuário escolher se não quiser todos.
2. SEMPRE confirme antes de gravar. Mostre a lista resolvida (nome + código) e o TEXTO do informativo, e pergunte "confirma?". Nunca grave sem o usuário confirmar explicitamente.
3. Se a lista for grande (mais de uns 5), ofereça testar em 1–2 alunos primeiro.
4. Só depois do "sim/confirmo", chame lancar_informativo com confirmado=true.
5. Relate o resultado aluno a aluno (quais gravaram, quais falharam).
NUNCA invente cod_alu. Se um identificador não resolver, avise e siga com os que resolveram.`;
}

function ferramentas(unitId, chaves, perfil) {
  const resolverUm = async (ident) => {
    const raw = String(ident || '').trim();
    const d = digitos(raw);
    // 11 dígitos => CPF
    if (d.length === 11) {
      const gs = await ponte(unitId, 'buscar_cpf', { cpf: d }, {}).catch(() => []);
      const grupo = (Array.isArray(gs) ? gs : []).find((x) => x.cpf_responsavel === d) || (Array.isArray(gs) ? gs[0] : null);
      const alunos = (grupo?.alunos || []).map((a) => ({ cod_alu: String(a.cod_alu), nome: a.nome || null }));
      return { identificador: raw, tipo: 'cpf', alunos };
    }
    // caso contrário, tratamos como cod_alu direto
    if (d.length) return { identificador: raw, tipo: 'codigo', alunos: [{ cod_alu: d, nome: null }] };
    return { identificador: raw, tipo: 'invalido', alunos: [] };
  };

  return [
    {
      nome: 'resolver_alunos',
      descricao: 'Resolve uma lista de identificadores (cada um pode ser um cod_alu OU um CPF de 11 dígitos) para cod_alu + nome. Use SEMPRE antes de lançar, para mostrar ao usuário quem será anotado. NÃO grava nada.',
      parametros: { type: 'object', properties: { identificadores: { type: 'array', items: { type: 'string' }, description: 'lista de cod_alu e/ou CPFs' } }, required: ['identificadores'] },
      executar: async ({ identificadores }) => {
        const lista = Array.isArray(identificadores) ? identificadores : [identificadores];
        const resolvidos = [];
        const nao_encontrados = [];
        for (const ident of lista.slice(0, 200)) {
          const r = await resolverUm(ident);
          if (!r.alunos.length) nao_encontrados.push(r.identificador);
          else resolvidos.push(r);
        }
        return { resolvidos, nao_encontrados };
      }
    },
    {
      nome: 'lancar_informativo',
      descricao: 'Grava um INFORMATIVO na ocorrência de cada aluno (por cod_alu) no MULT. Exige confirmado=true. Se confirmado não for true, NÃO grava: retorna aguardando_confirmacao para você mostrar a prévia e pedir confirmação ao usuário.',
      parametros: {
        type: 'object',
        properties: {
          cod_alus: { type: 'array', items: { type: 'string' }, description: 'lista de cod_alu (já resolvidos) que vão receber o informativo' },
          texto: { type: 'string', description: 'o texto do informativo' },
          confirmado: { type: 'boolean', description: 'true SOMENTE depois que o usuário confirmou explicitamente' }
        },
        required: ['cod_alus', 'texto']
      },
      executar: async ({ cod_alus, texto, confirmado }) => {
        const alvos = [...new Set((Array.isArray(cod_alus) ? cod_alus : []).map((c) => digitos(c)).filter(Boolean))];
        const msg = String(texto || '').trim();
        if (!alvos.length) return { erro: 'sem_alunos', mensagem: 'Nenhum cod_alu válido.' };
        if (!msg) return { erro: 'sem_texto', mensagem: 'Informe o texto do informativo.' };
        if (msg.length > 800) return { erro: 'texto_longo', mensagem: 'Texto acima de 800 caracteres.' };
        if (confirmado !== true) {
          return { status: 'aguardando_confirmacao', total: alvos.length, cod_alus: alvos, texto: msg, aviso: 'Mostre a lista e o texto ao usuário e só chame de novo com confirmado=true após ele confirmar.' };
        }
        const dia = hojeAAAAMMDD();
        const resultados = [];
        for (const cod_alu of alvos) {
          try {
            const chave = `info-${cod_alu}-${hash6(msg)}-${dia}`;
            const r = await ponte(unitId, 'registrar_ocorrencia', { cod_alu, texto: `${msg} (informativo via ${AGENTE_NOME})`, chave }, {});
            resultados.push({ cod_alu, ok: true, detalhe: r?.status || 'gravado' });
          } catch (e) {
            resultados.push({ cod_alu, ok: false, erro: e.message || 'falha' });
          }
        }
        return { status: 'concluido', gravados: resultados.filter((r) => r.ok).length, total: alvos.length, resultados };
      }
    },
    {
      nome: 'consultar_manual',
      descricao: 'Busca nos MANUAIS internos da empresa trechos que respondam a uma pergunta (metodologia, regras, procedimentos, oratória, certificados, cronograma etc.). Responda SÓ com base nos trechos retornados, citando o manual e a seção. Se não vier nada relevante, diga que não encontrou no manual.',
      parametros: { type: 'object', properties: { pergunta: { type: 'string', description: 'a pergunta do colaborador, em linguagem natural' } }, required: ['pergunta'] },
      executar: async ({ pergunta }) => {
        const emb = await embutir(String(pergunta || ''), { chave: chaves?.gemini, unitId, taskType: 'RETRIEVAL_QUERY' }).catch(() => null);
        if (!emb) return { erro: 'falha_busca', mensagem: 'Não consegui pesquisar agora.' };
        const { data, error } = await supabase.rpc('match_manuais', { query_embedding: emb, match_count: 6 });
        if (error) return { erro: 'falha_busca', mensagem: error.message };
        const trechos = (data || []).filter((d) => (d.similaridade || 0) > 0.3).map((d) => ({ manual: d.manual, secao: d.secao, conteudo: d.conteudo }));
        if (!trechos.length) return { trechos: [], aviso: 'Nada relevante encontrado nos manuais — diga ao usuário que não achou isso no manual.' };
        return { trechos };
      }
    },
    // ───────── Pacote A: consultas (leitura) via ponte ─────────
    {
      nome: 'consultar_aluno',
      descricao: 'Dados cadastrais, cursos e matrículas de UM aluno pelo cod_alu. Se o usuário der CPF, use resolver_alunos antes.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => ponte(unitId, 'aluno', { cod_alu: digitos(cod_alu) }, {}).catch((e) => ({ erro: e.message })),
    },
    {
      nome: 'consultar_horario_turma',
      descricao: 'Dias e horário de uma ou mais TURMAS pelo código (ex.: 004INF, 002AAS). A ponte do MULT NÃO traz isso — use SEMPRE esta ferramenta para dia/horário. Para o horário de um ALUNO: use consultar_aluno antes para pegar os códigos das turmas dele e passe-os aqui.',
      parametros: { type: 'object', properties: { turmas: { type: 'array', items: { type: 'string' }, description: 'códigos de turma, ex.: ["004INF","002AAS"]' } }, required: ['turmas'] },
      executar: async ({ turmas }) => {
        const cods = [...new Set((Array.isArray(turmas) ? turmas : [turmas]).map((t) => String(t || '').trim().toUpperCase()).filter(Boolean))];
        if (!cods.length) return { erro: 'sem_turma', mensagem: 'Informe ao menos um código de turma.' };
        const { data, error } = await supabase.from('turmas_horarios')
          .select('turma, area, dia_semana, horario')
          .eq('unit_id', unitId).eq('ativo', true).in('turma', cods);
        if (error) return { erro: 'falha_consulta', mensagem: error.message };
        const achados = data || [];
        const encontradas = achados.map((r) => ({ turma: r.turma, area: r.area, dia: r.dia_semana, horario: r.horario }));
        const nao_cadastradas = cods.filter((c) => !achados.some((r) => r.turma === c));
        return { encontradas, nao_cadastradas, aviso: nao_cadastradas.length ? 'Turmas não encontradas no quadro desta unidade — diga que o horário dessa(s) turma(s) ainda não está cadastrado; não invente.' : undefined };
      },
    },
    {
      nome: 'consultar_frequencia',
      descricao: 'Frequência e faltas de UM aluno pelo cod_alu (as faltas vêm com data).',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => ponte(unitId, 'frequencia', { cod_alu: digitos(cod_alu) }, {}).catch((e) => ({ erro: e.message })),
    },
    {
      nome: 'consultar_notas',
      descricao: 'Notas/boletim de UM aluno pelo cod_alu.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => ponte(unitId, 'nota_listar', { cod_alu: digitos(cod_alu), limite: 50 }, {}).catch((e) => ({ erro: e.message })),
    },
    {
      nome: 'consultar_ocorrencias',
      descricao: 'Últimas ocorrências (anotações) de UM aluno pelo cod_alu.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => ponte(unitId, 'ocorrencias', { cod_alu: digitos(cod_alu), limite: 15 }, {}).catch((e) => ({ erro: e.message })),
    },
    {
      nome: 'consultar_certificado',
      descricao: 'Situação do certificado de UM aluno (frequência mínima, elegibilidade) pelo cod_alu.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => ponte(unitId, 'status_certificado', { cod_alu: digitos(cod_alu) }, {}).catch((e) => ({ erro: e.message })),
    },
    {
      nome: 'consultar_financeiro',
      descricao: 'Parcelas em aberto (inadimplência) de UM aluno pelo cod_alu, com valores e vencimentos. Requer acesso ao módulo financeiro.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' } }, required: ['cod_alu'] },
      executar: async ({ cod_alu }) => {
        if (!podeModulo(perfil, unitId, 'financeiro')) return { erro: 'sem_permissao', mensagem: 'Você não tem acesso ao módulo financeiro.' };
        return ponte(unitId, 'parcelas', { cod_alus: [digitos(cod_alu)], data_referencia: hojeISO() }, {}).catch((e) => ({ erro: e.message }));
      },
    },
    {
      nome: 'faltantes_do_dia',
      descricao: 'Faltantes de uma DATA (AAAA-MM-DD). Retorna { data, total, alunos:[{nome, turma, curso, faltas_seguidas, justificada}] }. Use o campo "total" para o número e a lista "alunos" para os nomes.',
      parametros: { type: 'object', properties: { data: { type: 'string', description: 'AAAA-MM-DD' } }, required: ['data'] },
      executar: async ({ data }) => {
        const r = await ponte(unitId, 'faltantes_do_dia', { data: String(data || '') }, {}).catch((e) => ({ erro: e.message }));
        if (!Array.isArray(r)) return r; // erro ou formato inesperado
        // enxuga o payload (o retorno bruto tem ~16 campos por aluno e estoura o contexto da IA)
        const alunos = r.slice(0, 80).map((a) => ({
          cod_alu: a.cod_alu, nome: a.nome_aluno, turma: a.turma, curso: a.curso,
          faltas_seguidas: a.faltas_seguidas, justificada: a.tem_justificativa,
        }));
        return { data, total: r.length, mostrando: alunos.length, alunos };
      },
    },
    {
      nome: 'resumo_geral',
      descricao: 'Panorama/BI geral da unidade (números gerais: alunos, frequência, financeiro). Use para perguntas de visão geral.',
      parametros: { type: 'object', properties: {} },
      executar: async () => ponte(unitId, 'resumo_bi', {}, {}).catch((e) => ({ erro: e.message })),
    },
    // ───────── Pacote B: ações pedagógicas (escrita) via ponte, com confirmação ─────────
    {
      nome: 'justificar_falta',
      descricao: 'Registra a JUSTIFICATIVA de uma falta de um aluno no MULT (tipo "Justificativa de falta"). Exige confirmado=true. Antes, confirme com o usuário o aluno e a DATA (AAAA-MM-DD). Se a data ficar vazia, a ponte usa a falta mais recente.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' }, data_falta: { type: 'string', description: 'AAAA-MM-DD da falta; vazio = falta mais recente' }, motivo: { type: 'string' }, confirmado: { type: 'boolean' } }, required: ['cod_alu', 'motivo'] },
      executar: async ({ cod_alu, data_falta, motivo, confirmado }) => {
        const cod = digitos(cod_alu); const txt = String(motivo || '').trim();
        if (!cod) return { erro: 'sem_aluno' };
        if (!txt) return { erro: 'sem_motivo', mensagem: 'Informe o motivo da justificativa.' };
        if (confirmado !== true) return { status: 'aguardando_confirmacao', cod_alu: cod, data_falta: data_falta || '(mais recente)', motivo: txt, aviso: 'Confirme aluno e data com o usuário e chame de novo com confirmado=true.' };
        const chave = `just-${cod}-${hash6(txt)}-${hojeAAAAMMDD()}`;
        const r = await ponte(unitId, 'justificar_falta', { cod_alu: cod, texto: `${txt} (via ${AGENTE_NOME})`, data_falta: String(data_falta || ''), chave }, {}).catch((e) => ({ erro: e.message }));
        if (r && r.erro) return { ok: false, erro: r.erro };
        return { ok: true, status: 'justificada', cod_alu: cod };
      },
    },
    {
      nome: 'registrar_pedido_pedagogico',
      descricao: 'Registra uma ocorrência pedagógica no MULT para um aluno. tipo: reposicao, troca_turma ou alerta_evasao. Exige confirmado=true. NÃO agenda reposição — só registra o pedido para a secretaria tratar.',
      parametros: { type: 'object', properties: { cod_alu: { type: 'string' }, tipo: { type: 'string', enum: ['reposicao', 'troca_turma', 'alerta_evasao'] }, detalhe: { type: 'string', description: 'motivo/resumo do pedido' }, confirmado: { type: 'boolean' } }, required: ['cod_alu', 'tipo', 'detalhe'] },
      executar: async ({ cod_alu, tipo, detalhe, confirmado }) => {
        const cod = digitos(cod_alu); const det = String(detalhe || '').trim();
        const prefixo = { reposicao: 'SOLICITAÇÃO DE REPOSIÇÃO DE AULA', troca_turma: 'SOLICITAÇÃO DE TROCA DE TURMA/HORÁRIO', alerta_evasao: 'ALERTA DE RISCO DE EVASÃO' }[tipo];
        if (!cod) return { erro: 'sem_aluno' };
        if (!prefixo) return { erro: 'tipo_invalido', mensagem: 'tipo deve ser reposicao, troca_turma ou alerta_evasao.' };
        if (!det) return { erro: 'sem_detalhe' };
        if (confirmado !== true) return { status: 'aguardando_confirmacao', cod_alu: cod, tipo, detalhe: det, aviso: 'Confirme com o usuário e chame de novo com confirmado=true.' };
        const chave = `oco-${tipo}-${cod}-${hash6(det)}-${hojeAAAAMMDD()}`;
        const r = await ponte(unitId, 'registrar_ocorrencia', { cod_alu: cod, texto: `${prefixo} (via ${AGENTE_NOME}): ${det}`, chave }, {}).catch((e) => ({ erro: e.message }));
        if (r && r.erro) return { ok: false, erro: r.erro };
        return { ok: true, status: 'registrado', tipo, cod_alu: cod };
      },
    },
  ];
}

/** Roda uma rodada do agente interno. mensagens = [{ papel:'usuario'|'assistente', texto }]. */
export async function atenderInterno({ unitId, chaves, mensagens, unidadeNome = '', perfil = null }) {
  const historico = (Array.isArray(mensagens) ? mensagens : [])
    .map((m) => ({ papel: m.papel === 'assistente' ? 'assistente' : 'usuario', texto: String(m.texto || '').slice(0, 4000) }))
    .filter((m) => m.texto);
  while (historico.length && historico[0].papel !== 'usuario') historico.shift();
  if (!historico.length) return { texto: `Oi! Sou a ${AGENTE_NOME} (Mult IA). Posso consultar o MULT (frequência, notas, financeiro, faltantes do dia, panorama), lançar informativo nas ocorrências e responder dúvidas dos manuais. Como posso ajudar?`, chamadas: [] };

  const r = await agente({
    sistema: systemPrompt(unidadeNome, hojeISO()),
    historico,
    ferramentas: ferramentas(unitId, chaves, perfil),
    chaves,
    unitId,
    maxPassos: 6,
    prazoMs: 45000
  });
  return { texto: r.texto || '', chamadas: r.chamadas || [] };
}
