import crypto from 'node:crypto';
import { supabase, registrar, CFG } from './base.js';

// WhatsApp Cloud API (Meta). Transporte oficial, 100% independente do gateway Baileys.
// Envio: templates (proativo, fora da janela de 24h) e texto livre (dentro da janela de 24h).
// Recebimento: webhook direto Meta -> Vercel (ver api/whatsapp-webhook.js).
const GRAPH = 'https://graph.facebook.com';

// Config da Cloud API. `over` traz credenciais POR UNIDADE (multi-Meta); campos preenchidos
// ganham das envs globais, campos vazios caem no fallback da env (compat conta única).
function cloudCfg(over = {}) {
  const env = {
    token: process.env.WHATSAPP_TOKEN || '',
    phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    wabaId: process.env.WHATSAPP_WABA_ID || '',
    verify: process.env.WHATSAPP_VERIFY_TOKEN || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    version: process.env.WHATSAPP_API_VERSION || 'v23.0'
  };
  const pick = {};
  for (const k of Object.keys(env)) if (over && over[k]) pick[k] = over[k];
  return { ...env, ...pick };
}

/** Config da Cloud API da UNIDADE (multi-Meta): SÓ as credenciais da própria unidade
 *  (unit_secrets + phone_number_id em units). **SEM fallback pra env/outra conta** — cada
 *  unidade roda exclusivamente com a sua conta Meta e seu número. Incompleta ⇒ campos vazios
 *  (o chamador recusa o envio em vez de usar outra conta/linha). */
export async function cloudCfgUnidade(unitId) {
  const vazio = { token: '', phoneId: '', wabaId: '', appSecret: '', verify: '', version: 'v23.0' };
  if (!unitId) return vazio;
  try {
    const [{ data: s }, { data: u }] = await Promise.all([
      supabase.from('unit_secrets').select('wa_token, wa_waba_id, wa_app_secret, wa_verify_token, wa_api_version').eq('unit_id', unitId).maybeSingle(),
      supabase.from('units').select('wa_phone_number_id').eq('id', unitId).maybeSingle()
    ]);
    return {
      token: s?.wa_token || '',
      phoneId: u?.wa_phone_number_id || '',
      wabaId: s?.wa_waba_id || '',
      appSecret: s?.wa_app_secret || '',
      verify: s?.wa_verify_token || '',
      version: s?.wa_api_version || 'v23.0'
    };
  } catch {
    return vazio;
  }
}

/** Verificação do webhook (GET hub.challenge). Multi-Meta: aceita o verify token da env
 *  global OU o de QUALQUER unidade (unit_secrets.wa_verify_token). */
export async function cloudVerificarChallenge(searchParams) {
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');
  if (mode !== 'subscribe' || !token) return { ok: false, challenge: '' };
  const envVerify = process.env.WHATSAPP_VERIFY_TOKEN || '';
  if (envVerify && token === envVerify) return { ok: true, challenge: String(challenge ?? '') };
  try {
    const { data } = await supabase.from('unit_secrets').select('unit_id').eq('wa_verify_token', token).maybeSingle();
    if (data) return { ok: true, challenge: String(challenge ?? '') };
  } catch { /* ignore */ }
  return { ok: false, challenge: '' };
}

/** Valida a assinatura X-Hub-Signature-256 da Meta sobre o corpo CRU (raw body).
 *  appSecret explícito (da unidade) vence; sem ele, cai no app-secret global da env. */
export function cloudAssinaturaValida(rawBody, header, appSecret = null) {
  const secret = appSecret || cloudCfg().appSecret;
  if (!secret || !header) return false;
  try {
    const esperado = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(header);
    const b = Buffer.from(esperado);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Recusar de verdade requisições sem assinatura válida? (padrão: não — modo auditoria). */
export function cloudAssinaturaEnforce() { return process.env.WHATSAPP_VERIFY_ENFORCE === '1'; }

export function cloudConfigurado() {
  const c = cloudCfg();
  return !!(c.token && c.phoneId);
}

const soDigitos = (t) => String(t || '').replace(/\D/g, '');

async function graphEnviar(phoneId, payload, { cfg = null, unitId = null, conversaId = null, rotulo = 'enviar' } = {}) {
  const c = cfg || cloudCfg();
  const pid = phoneId || c.phoneId;
  const inicio = Date.now();
  if (!c.token || !pid) {
    await registrar('wa_cloud', rotulo, false, { unitId, conversaId, detalhe: { erro: 'config_ausente' } });
    return { ok: false, status: 'erro', erro: 'config_ausente', msgId: null };
  }
  try {
    const r = await fetch(`${GRAPH}/${c.version}/${encodeURIComponent(pid)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
      signal: AbortSignal.timeout(20000)
    });
    const json = await r.json().catch(() => ({}));
    const msgId = json?.messages?.[0]?.id || null;
    const ok = r.ok && !!msgId;
    await registrar('wa_cloud', rotulo, ok, {
      unitId, conversaId, duracaoMs: Date.now() - inicio,
      detalhe: ok ? { msgId } : { http: r.status, erro: json?.error?.message || json?.error?.type || 'falha' }
    });
    return { ok, status: ok ? 'sent' : 'erro', msgId, erro: ok ? null : (json?.error?.message || 'falha'), raw: json };
  } catch (e) {
    await registrar('wa_cloud', rotulo, false, { unitId, conversaId, duracaoMs: Date.now() - inicio, detalhe: { erro: e.message } });
    return { ok: false, status: 'erro', erro: e.message, msgId: null };
  }
}

/** Texto livre — SÓ válido dentro da janela de 24h (respostas do agente a quem acabou de escrever). */
export function cloudEnviarTexto(telefone, texto, opts = {}) {
  return graphEnviar(opts.phoneId, {
    to: soDigitos(telefone),
    type: 'text',
    text: { preview_url: false, body: String(texto || '').slice(0, 4096) }
  }, { ...opts, rotulo: 'enviar_texto' });
}

/** Template aprovado — usado para mensagens proativas (réguas) fora da janela de 24h. */
export function cloudEnviarTemplate(telefone, { nome, idioma = 'pt_BR', componentes = [] }, opts = {}) {
  const template = { name: String(nome || ''), language: { code: idioma } };
  if (componentes && componentes.length) template.components = componentes;
  return graphEnviar(opts.phoneId, { to: soDigitos(telefone), type: 'template', template }, { ...opts, rotulo: 'enviar_template' });
}

/** Cria (submete para análise) um template na WABA via Graph API. Duplicado conta como 'existente'. */
export async function cloudCriarTemplate({ nome, categoria = 'UTILITY', idioma = 'pt_BR', corpo, exemplos = [] }, cfg = null) {
  const c = cfg || cloudCfg();
  if (!c.token || !c.wabaId) return { ok: false, nome, status: 'config_ausente' };
  const body = {
    name: nome,
    language: idioma,
    category: categoria,
    components: [{ type: 'BODY', text: corpo, example: { body_text: [exemplos.map((e) => String(e))] } }]
  };
  try {
    const r = await fetch(`${GRAPH}/${c.version}/${encodeURIComponent(c.wabaId)}/message_templates`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    const json = await r.json().catch(() => ({}));
    if (r.ok && json.id) return { ok: true, nome, status: json.status || 'enviado', id: json.id };
    const msg = String(json?.error?.error_user_msg || json?.error?.message || '').toLowerCase();
    if (msg.includes('already exists') || msg.includes('já existe')) return { ok: true, nome, status: 'existente' };
    return { ok: false, nome, status: 'erro', erro: json?.error?.message || `http_${r.status}` };
  } catch (e) {
    return { ok: false, nome, status: 'erro', erro: e.message };
  }
}

/** Baixa uma mídia recebida (áudio/imagem/documento) da Cloud API. Retorna { base64, mime } ou null. */
export async function cloudBaixarMidia(mediaId, cfg = null) {
  const c = cfg || cloudCfg();
  if (!mediaId || !c.token) return null;
  try {
    const meta = await fetch(`${GRAPH}/${c.version}/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(15000)
    }).then((r) => r.json()).catch(() => null);
    if (!meta || !meta.url) return null;
    const resp = await fetch(meta.url, { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(20000) });
    if (!resp.ok) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    return { base64: buf.toString('base64'), mime: meta.mime_type || resp.headers.get('content-type') || null };
  } catch { return null; }
}

/**
 * Extrai as mensagens recebidas do payload da Meta, já no formato que o processarEntrada espera.
 * Áudio/imagem/documento ficam marcados (mediaId) para o download de mídia na Fase 2.
 */
export function cloudExtrairMensagens(body) {
  const out = [];
  for (const entry of (body?.entry || [])) {
    for (const ch of (entry?.changes || [])) {
      const v = ch?.value || {};
      const phoneNumberId = v?.metadata?.phone_number_id || null;
      const nomes = {};
      for (const ct of (v?.contacts || [])) nomes[ct?.wa_id] = ct?.profile?.name || null;
      for (const m of (v?.messages || [])) {
        const tipo = m?.type;
        const p = {
          phone: m?.from,
          senderName: nomes[m?.from] || null,
          messageId: m?.id,
          fromMe: false,
          message: tipo === 'text' ? (m?.text?.body || '') : ''
        };
        if (tipo === 'audio') p.audioMediaId = m?.audio?.id || null;
        if (tipo === 'image' || tipo === 'document' || tipo === 'video') {
          p.mediaId = m?.[tipo]?.id || null;
          p.mediaMimeType = m?.[tipo]?.mime_type || null;
          p.mediaKind = tipo;
        }
        out.push({ wabaId: entry?.id || null, phoneNumberId, tipo, p });
      }
    }
  }
  return out;
}

/** Resolve a unidade pelo Phone Number ID que recebeu a mensagem. */
export async function cloudUnidadePorPhoneId(phoneNumberId) {
  if (!phoneNumberId) return null;
  const { data } = await supabase.from('units')
    .select('id, transporte, wa_phone_number_id')
    .eq('wa_phone_number_id', String(phoneNumberId)).maybeSingle();
  return data || null;
}

// Limite de mídia que subimos pro bucket (comprovantes são fotos/PDF pequenos).
const LIMITE_MIDIA_BYTES = 20 * 1024 * 1024; // 20 MB

function extDeMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('pdf')) return 'pdf';
  if (m.includes('mp4')) return 'mp4';
  return 'bin';
}

/**
 * Baixa a mídia (imagem/documento/vídeo) da Cloud API e sobe pro bucket do Supabase,
 * deixando o payload NO MESMO FORMATO do Baileys (mediaPath/mediaMimeType/mediaFileName),
 * pra cair no mesmo fluxo de comprovantes do processarEntrada/receberArquivo.
 * Muta `p` no lugar. Em falha, marca mediaError/mediaTooLarge (o fluxo chama humano).
 */
export async function cloudPrepararMidia(p, unitId, cfg = null) {
  try {
    const mid = await cloudBaixarMidia(p.mediaId, cfg);
    if (!mid || !mid.base64) { p.mediaError = true; return; }
    const buf = Buffer.from(mid.base64, 'base64');
    if (buf.length > LIMITE_MIDIA_BYTES) { p.mediaTooLarge = true; return; }
    const mime = p.mediaMimeType || mid.mime || 'application/octet-stream';
    const ext = extDeMime(mime);
    const path = `cloud/${unitId}/${p.messageId || Date.now()}.${ext}`;
    const { error } = await supabase.storage.from(CFG.bucket).upload(path, buf, { contentType: mime, upsert: true });
    if (error) { p.mediaError = true; return; }
    p.mediaPath = path;
    p.mediaMimeType = mime;
    p.mediaFileName = p.mediaFileName || `comprovante.${ext}`;
  } catch {
    p.mediaError = true;
  }
}
