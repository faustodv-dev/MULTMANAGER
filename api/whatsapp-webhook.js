import { CFG, igual, faltandoConfig, registrar } from './_lib/base.js';
import { processarEntrada } from './_lib/entrada.js';
import { flushOcorrenciasEnviadas } from './_lib/ocorrencias.js';
import {
  cloudVerificarChallenge, cloudExtrairMensagens, cloudUnidadePorPhoneId,
  cloudBaixarMidia, cloudPrepararMidia,
  cloudAssinaturaValida, cloudAssinaturaEnforce, cloudCfgUnidade
} from './_lib/whatsapp_cloud.js';

export const config = { maxDuration: 60 };

// Estilo web-standard (Request→Response): preciso pra ler o corpo CRU (raw body) e
// validar a assinatura X-Hub-Signature-256 da Meta. O contrato do gateway (Baileys) é
// IDÊNTICO ao anterior: mesmo header x-webhook-secret, mesmo corpo JSON, mesmas respostas.
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

/** WhatsApp Cloud API (Meta): verificação do webhook (GET hub.challenge). Multi-Meta. */
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const r = await cloudVerificarChallenge(searchParams);
  if (r.ok) return new Response(r.challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
  return json({ erro: 'verify_falhou' }, 403);
}

/** Recebe as mensagens do gateway (Render/Baileys) E da WhatsApp Cloud API (Meta). */
export async function POST(request) {
  const raw = await request.text();
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }

  // ── WhatsApp Cloud API (Meta): mensagens recebidas ──
  // Payload da Meta: object === 'whatsapp_business_account'. Fluxo próprio, independente do Baileys.
  if (body && body.object === 'whatsapp_business_account') {
    const itens = cloudExtrairMensagens(body);
    // Multi-Meta: resolve a unidade pelo phone_number_id da 1ª mensagem → credencial da conta DELA
    // (token p/ mídia, app-secret p/ assinatura). Um POST da Meta pertence a um app só.
    const unidade0 = itens[0]?.phoneNumberId ? await cloudUnidadePorPhoneId(itens[0].phoneNumberId) : null;
    const cfg = await cloudCfgUnidade(unidade0?.id || null);

    // Assinatura X-Hub-Signature-256 sobre o corpo CRU, com o app-secret DA UNIDADE (fallback env).
    // Modo AUDITORIA por padrão (só LOGA); recusa de verdade só com WHATSAPP_VERIFY_ENFORCE=1.
    if (cfg.appSecret) {
      const header = request.headers.get('x-hub-signature-256') || '';
      const ok = cloudAssinaturaValida(raw, header, cfg.appSecret);
      const enforce = cloudAssinaturaEnforce();
      await registrar('wa_cloud', 'assinatura', ok, { unitId: unidade0?.id || null, detalhe: { enforce, temHeader: !!header } });
      if (enforce && !ok) return json({ erro: 'assinatura_invalida' }, 401);
    }
    try {
      for (const it of itens) {
        const unidade = it.phoneNumberId === itens[0]?.phoneNumberId ? unidade0 : await cloudUnidadePorPhoneId(it.phoneNumberId);
        const ucfg = (unidade0 && unidade?.id === unidade0.id) ? cfg : await cloudCfgUnidade(unidade?.id || null);
        await registrar('wa_cloud', 'inbound', true, {
          unitId: unidade?.id || null,
          detalhe: { tipo: it.tipo, de: it.p.phone, resolveu: !!unidade, transporte: unidade?.transporte || null }
        });
        if (unidade && unidade.transporte === 'cloud') {
          // Áudio: baixa a mídia da Cloud API → base64 (o processarEntrada transcreve).
          if (it.tipo === 'audio' && it.p.audioMediaId) {
            const mid = await cloudBaixarMidia(it.p.audioMediaId, ucfg);
            if (mid) { it.p.audioBase64 = mid.base64; it.p.audioMimeType = mid.mime; }
          }
          // Imagem/documento/vídeo (comprovantes): baixa da Cloud e sobe pro bucket,
          // deixando o payload no mesmo formato do Baileys → cai no fluxo de comprovantes.
          if ((it.tipo === 'image' || it.tipo === 'document' || it.tipo === 'video') && it.p.mediaId) {
            await cloudPrepararMidia(it.p, unidade.id, ucfg);
          }
          if (
            (it.tipo === 'text' && it.p.message) ||
            (it.tipo === 'audio' && it.p.audioBase64) ||
            (it.p.mediaKind && (it.p.mediaPath || it.p.mediaTooLarge || it.p.mediaError))
          ) {
            await processarEntrada({ unitId: unidade.id, ...it.p }, { canal: 'whatsapp' });
          }
        }
      }
    } catch (e) {
      await registrar('wa_cloud', 'inbound', false, { detalhe: { erro: String(e.message || e).slice(0, 300) } });
    }
    return json({ received: true }, 200);
  }

  // ── Gateway (Baileys) ── contrato IDÊNTICO ao anterior.
  const faltando = faltandoConfig(['supabaseUrl', 'supabaseServiceKey', 'webhookSecret', 'gatewayUrl', 'gatewayKey']);
  if (faltando.length) return json({ erro: 'config_ausente', faltando }, 500);

  const segredo = request.headers.get('x-webhook-secret') || String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!igual(segredo, CFG.webhookSecret)) return json({ erro: 'nao_autorizado' }, 401);

  // Flush das ocorrências informativas: o gateway cutuca este mesmo endpoint (~60s) com
  // o header x-ocorrencias-flush. Isolado e idempotente — não afeta o fluxo de mensagens.
  // (Fica aqui porque o Vercel Hobby limita a 12 funções e não cabe uma rota nova.)
  if (request.headers.get('x-ocorrencias-flush')) {
    try {
      const flush = await flushOcorrenciasEnviadas({ limite: 150 });
      return json({ ok: true, flush }, 200);
    } catch (e) {
      return json({ ok: false, erro: String(e.message || e).slice(0, 200) }, 200);
    }
  }

  const status = await processarEntrada(body || {}, { canal: 'whatsapp' });
  return json({ status }, 200);
}
