import { supabase, usuarioDaRequisicao, podeModulo, lerCorpo } from './_lib/base.js';
import { enviarWhatsapp } from './_lib/gateway.js';
import { salvarMensagem, obterOuCriarConversa } from './_lib/conversa.js';

export const config = { maxDuration: 60 };

// Normaliza telefone BR para o formato WhatsApp (55 + DDD + número). Retorna null se inválido.
// Aceita o número já com 55 ou só DDD+número (prefixa 55). Valida DDD 11–99.
function normalizarFone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length >= 10 && d.length <= 11) d = '55' + d;
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) {
    const ddd = Number(d.slice(2, 4));
    if (ddd >= 11 && ddd <= 99) return d;
  }
  return null;
}

/** A secretaria responde pelo CRM; a conversa passa para atendimento humano.
 *  Com `conversa_id`: responde uma conversa existente (comportamento original).
 *  Sem `conversa_id` (+ `unidade` e `telefone`): INICIA uma conversa nova do menu Conversas
 *  — reusa `obterOuCriarConversa` (sem duplicar) e o mesmo caminho de envio. Transportе
 *  Baileys = texto livre; Cloud (Meta), fora da janela de 24h = `template` (passthrough). */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const perfil = await usuarioDaRequisicao(req);
  if (!perfil) return res.status(401).json({ erro: 'nao_autenticado' });

  const { conversa_id, texto, unidade, telefone, nome, template } = await lerCorpo(req);
  const msg = String(texto || '').trim();

  let conversa;
  if (conversa_id) {
    const { data } = await supabase.from('conversas').select('*').eq('id', conversa_id).maybeSingle();
    if (!data) return res.status(404).json({ erro: 'conversa_nao_encontrada' });
    if (!podeModulo(perfil, data.unit_id, 'atendimento')) return res.status(403).json({ erro: 'sem_permissao' });
    conversa = data;
  } else {
    // Iniciar conversa nova (menu Conversas → Nova conversa). Permissão ANTES de criar.
    if (!unidade) return res.status(400).json({ erro: 'parametros' });
    if (!podeModulo(perfil, unidade, 'atendimento')) return res.status(403).json({ erro: 'sem_permissao' });
    const fone = normalizarFone(telefone);
    if (!fone) return res.status(400).json({ erro: 'telefone_invalido' });
    conversa = await obterOuCriarConversa(unidade, fone, { nome: String(nome || '').trim() || null, canal: 'whatsapp' });
  }

  // Sem template exige texto. Com template (unidade Cloud, fora da janela 24h) o texto é só o registro local.
  const temTemplate = !!(template && template.categoria);
  if ((!msg && !temTemplate) || msg.length > 4000) return res.status(400).json({ erro: 'parametros' });

  const textoRegistro = msg || `[template: ${String(template.categoria).slice(0, 40)}]`;
  const env = await enviarWhatsapp(conversa.unit_id, conversa.telefone, msg, {
    remoteJid: conversa.remote_jid, conversaId: conversa.id, template: temTemplate ? template : null
  });
  await salvarMensagem(conversa, {
    direcao: 'out', autor: 'humano', texto: textoRegistro, enviado_por: perfil.id,
    wa_message_id: env.msgId || null, status_envio: env.ok ? env.status : `erro: ${env.erro || ''}`.slice(0, 200)
  });
  await supabase.from('conversas').update({ status: 'humano', atribuido_a: conversa.atribuido_a || perfil.id, nao_lidas: 0 }).eq('id', conversa.id);
  if (!env.ok) return res.status(502).json({ erro: 'falha_envio', detalhe: env.erro });
  return res.status(200).json({ ok: true, conversa_id: conversa.id });
}
