import { CFG, registrar, supabase } from './base.js';
import { simulando } from './contexto.js';
import { cloudEnviarTexto } from './whatsapp_cloud.js';

/** Envia texto (e opcionalmente um documento) pelo WhatsApp da unidade.
 *  Roteia pelo transporte da unidade: 'baileys' (gateway Render, padrão) ou 'cloud' (Cloud API/Meta). */
export async function enviarWhatsapp(unitId, telefone, texto, { remoteJid = null, documento = null, conversaId = null, aguardarEntrega = true } = {}) {
  if (simulando()) return { ok: true, status: 'simulado', erro: null, msgId: null };

  // Transporte 'cloud': envia pela Cloud API. Texto livre só vale dentro da janela de 24h
  // (respostas do agente). Envio proativo/régua fora da janela exige TEMPLATE (ver Fase 2).
  // Documento pela Cloud também fica para a Fase 2 — por ora, documento cai no gateway.
  try {
    if (!documento) {
      const { data: u } = await supabase.from('units').select('transporte, wa_phone_number_id').eq('id', unitId).maybeSingle();
      if (u && u.transporte === 'cloud') {
        return await cloudEnviarTexto(telefone, texto, { phoneId: u.wa_phone_number_id || null, unitId, conversaId });
      }
    }
  } catch { /* leitura falhou: segue no gateway (comportamento atual) */ }

  const inicio = Date.now();
  try {
    const resp = await fetch(`${CFG.gatewayUrl}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.gatewayKey },
      body: JSON.stringify({ unitId, phone: telefone, remoteJid, message: texto || '', document: documento, waitForDelivery: aguardarEntrega }),
      signal: AbortSignal.timeout(aguardarEntrega ? 50000 : 20000)
    });
    const json = await resp.json().catch(() => ({}));
    const ok = resp.ok && (json.status === 'sent' || json.status === 'queued_humanized');
    await registrar('gateway', documento ? 'enviar_documento' : 'enviar_texto', ok, {
      unitId, conversaId, duracaoMs: Date.now() - inicio, detalhe: ok ? { status: json.status } : { http: resp.status, erro: json.error }
    });
    return { ok, status: json.status || 'erro', erro: json.error || null, msgId: json.msgId || null };
  } catch (e) {
    await registrar('gateway', 'enviar', false, { unitId, conversaId, duracaoMs: Date.now() - inicio, detalhe: { erro: e.message } });
    return { ok: false, status: 'erro', erro: e.message };
  }
}
