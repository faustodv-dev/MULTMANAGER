import { CFG, igual, faltandoConfig, registrar } from './_lib/base.js';
import { processarEntrada } from './_lib/entrada.js';
import { flushOcorrenciasEnviadas } from './_lib/ocorrencias.js';
import { cloudVerificar, cloudExtrairMensagens, cloudUnidadePorPhoneId, cloudBaixarMidia, cloudPrepararMidia } from './_lib/whatsapp_cloud.js';

export const config = { maxDuration: 60 };

/** Recebe as mensagens do gateway (Render/Baileys) E da WhatsApp Cloud API (Meta) e responde pelo agente. */
export default async function handler(req, res) {
  // ── WhatsApp Cloud API (Meta): verificação do webhook (GET hub.challenge) ──
  if (req.method === 'GET') return cloudVerificar(req, res);

  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });

  // ── WhatsApp Cloud API (Meta): mensagens recebidas (POST) ──
  // Payload da Meta: object === 'whatsapp_business_account'. Fluxo próprio, independente do gateway/Baileys.
  // Responde 200 rápido. Só aciona o agente se a unidade existe E está no transporte 'cloud' (senão é só log).
  if (req.body && req.body.object === 'whatsapp_business_account') {
    try {
      const itens = cloudExtrairMensagens(req.body);
      for (const it of itens) {
        const unidade = await cloudUnidadePorPhoneId(it.phoneNumberId);
        await registrar('wa_cloud', 'inbound', true, {
          unitId: unidade?.id || null,
          detalhe: { tipo: it.tipo, de: it.p.phone, resolveu: !!unidade, transporte: unidade?.transporte || null }
        });
        if (unidade && unidade.transporte === 'cloud') {
          // Áudio: baixa a mídia da Cloud API → base64 (o processarEntrada transcreve).
          if (it.tipo === 'audio' && it.p.audioMediaId) {
            const mid = await cloudBaixarMidia(it.p.audioMediaId);
            if (mid) { it.p.audioBase64 = mid.base64; it.p.audioMimeType = mid.mime; }
          }
          // Imagem/documento/vídeo (comprovantes): baixa da Cloud e sobe pro bucket,
          // deixando o payload no mesmo formato do Baileys → cai no fluxo de comprovantes.
          if ((it.tipo === 'image' || it.tipo === 'document' || it.tipo === 'video') && it.p.mediaId) {
            await cloudPrepararMidia(it.p, unidade.id);
          }
          if (
            (it.tipo === 'text' && it.p.message) ||
            (it.tipo === 'audio' && it.p.audioBase64) ||
            (it.p.mediaKind && (it.p.mediaPath || it.p.mediaTooLarge || it.p.mediaError))
          ) {
            await processarEntrada({ unitId: unidade.id, ...it.p }, { canal: 'whatsapp' });
          }
        }
        // Assinatura X-Hub-Signature-256 do webhook: hardening logo antes do cutover.
      }
    } catch (e) {
      await registrar('wa_cloud', 'inbound', false, { detalhe: { erro: String(e.message || e).slice(0, 300) } });
    }
    return res.status(200).json({ received: true });
  }

  const faltando = faltandoConfig(['supabaseUrl', 'supabaseServiceKey', 'webhookSecret', 'gatewayUrl', 'gatewayKey']);
  if (faltando.length) return res.status(500).json({ erro: 'config_ausente', faltando });

  const segredo = req.headers['x-webhook-secret'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!igual(segredo, CFG.webhookSecret)) return res.status(401).json({ erro: 'nao_autorizado' });

  // Flush das ocorrências informativas: o gateway cutuca este mesmo endpoint (~60s) com
  // o header x-ocorrencias-flush. Isolado e idempotente — não afeta o fluxo de mensagens.
  // (Fica aqui porque o Vercel Hobby limita a 12 funções e não cabe uma rota nova.)
  if (req.headers['x-ocorrencias-flush']) {
    try {
      const flush = await flushOcorrenciasEnviadas({ limite: 150 });
      return res.status(200).json({ ok: true, flush });
    } catch (e) {
      return res.status(200).json({ ok: false, erro: String(e.message || e).slice(0, 200) });
    }
  }

  const status = await processarEntrada(req.body || {}, { canal: 'whatsapp' });
  return res.status(200).json({ status });
}
