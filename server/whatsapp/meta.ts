/**
 * Transporte Meta WhatsApp Cloud API: firma del webhook, normalización de
 * mensajes entrantes, descarga segura de media y envío de respuestas.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Reply } from './engine.js';

export const GRAPH_HOST = 'graph.facebook.com';
const MEDIA_HOST_SUFFIXES = ['fbcdn.net', 'whatsapp.net', 'fbsbx.com', 'facebook.com'];
const DEFAULT_TIMEOUT_MS = 10_000;

export const graphVersion = () => {
  const version = process.env.WHATSAPP_GRAPH_VERSION || 'v21.0';
  return /^v\d{1,2}\.\d$/.test(version) ? version : 'v21.0';
};

/** Compara en tiempo constante (también si las longitudes difieren). */
export function safeEqual(a: string, b: string) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function verifySignature(rawBody: Buffer, header: unknown, appSecret: string) {
  if (!appSecret || !Buffer.isBuffer(rawBody) || typeof header !== 'string') return false;
  if (!header.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(header, expected);
}

export function verifyChallenge(query: Record<string, unknown>, verifyToken: string): string | null {
  const mode = String(query['hub.mode'] ?? '');
  const token = String(query['hub.verify_token'] ?? '');
  const challenge = String(query['hub.challenge'] ?? '');
  if (!verifyToken || mode !== 'subscribe' || !safeEqual(token, verifyToken)) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(challenge)) return null;
  return challenge;
}

export type IncomingMessage = {
  id: string;
  from: string;
  timestamp: number; // ms
  contactName?: string;
} & (
  | { type: 'text'; text: string }
  | { type: 'button'; buttonId: string; title: string }
  | { type: 'audio'; mediaId: string; mimeType?: string }
  | { type: 'image'; mediaId: string; mimeType?: string; caption?: string }
  | { type: 'unsupported'; original: string }
);

const MEDIA_ID = /^\d{1,32}$/;
const PHONE = /^\d{8,15}$/;

/** Extrae y ordena (por timestamp) los mensajes válidos de un payload del webhook. */
export function extractMessages(payload: any): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const value = change?.value || {};
      const names = new Map<string, string>();
      for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
        if (contact?.wa_id) names.set(String(contact.wa_id), String(contact?.profile?.name || '').slice(0, 80));
      }
      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        const id = String(message?.id || '');
        const from = String(message?.from || '');
        const timestamp = Number(message?.timestamp) * 1000;
        if (!id || id.length > 200 || !PHONE.test(from) || !Number.isFinite(timestamp)) continue;
        const base = { id, from, timestamp, contactName: names.get(from) };
        switch (message.type) {
          case 'text':
            out.push({ ...base, type: 'text', text: String(message.text?.body || '').slice(0, 4096) });
            break;
          case 'interactive': {
            const reply = message.interactive?.button_reply || message.interactive?.list_reply;
            if (reply?.id) {
              out.push({ ...base, type: 'button', buttonId: String(reply.id).slice(0, 64), title: String(reply.title || '').slice(0, 40) });
            } else {
              out.push({ ...base, type: 'unsupported', original: 'interactive' });
            }
            break;
          }
          case 'button':
            out.push({ ...base, type: 'text', text: String(message.button?.text || message.button?.payload || '').slice(0, 256) });
            break;
          case 'audio':
            if (MEDIA_ID.test(String(message.audio?.id || ''))) {
              out.push({ ...base, type: 'audio', mediaId: String(message.audio.id), mimeType: message.audio?.mime_type });
            }
            break;
          case 'image':
            if (MEDIA_ID.test(String(message.image?.id || ''))) {
              out.push({
                ...base,
                type: 'image',
                mediaId: String(message.image.id),
                mimeType: message.image?.mime_type,
                caption: message.image?.caption ? String(message.image.caption).slice(0, 300) : undefined,
              });
            }
            break;
          default:
            out.push({ ...base, type: 'unsupported', original: String(message.type || 'desconocido').slice(0, 32) });
        }
      }
    }
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/** true solo para https, puerto por defecto y host de Meta (coincidencia exacta o subdominio). */
export function isAllowedMediaUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return MEDIA_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

export type MediaKind = 'image' | 'audio';

/** Detecta el tipo real por los primeros bytes; null si no es un formato permitido. */
export function sniffMime(bytes: Uint8Array, kind: MediaKind): string | null {
  const startsWith = (sig: number[], offset = 0) => sig.every((byte, i) => bytes[offset + i] === byte);
  if (kind === 'image') {
    if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
    return null;
  }
  if (startsWith([0x4f, 0x67, 0x67, 0x53])) return 'audio/ogg';
  if (startsWith([0x49, 0x44, 0x33]) || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (startsWith([0x66, 0x74, 0x79, 0x70], 4)) return 'audio/mp4';
  return null;
}

type FetchLike = typeof fetch;

async function fetchWithTimeout(fetchImpl: FetchLike, url: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new MediaError('too_large');
  const reader = response.body?.getReader();
  if (!reader) throw new MediaError('download_failed');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new MediaError('too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export class MediaError extends Error {
  constructor(public readonly code: 'too_large' | 'bad_type' | 'download_failed' | 'not_configured') {
    super(code);
  }
}

/**
 * Descarga un media de WhatsApp: metadata en Graph → URL temporal (validada) →
 * binario con tope de bytes y verificación de tipo real.
 */
export async function downloadMedia(
  mediaId: string,
  kind: MediaKind,
  maxBytes: number,
  fetchImpl: FetchLike = fetch,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!token) throw new MediaError('not_configured');
  if (!MEDIA_ID.test(mediaId)) throw new MediaError('download_failed');
  const headers = { Authorization: `Bearer ${token}` };

  const metaResponse = await fetchWithTimeout(fetchImpl, `https://${GRAPH_HOST}/${graphVersion()}/${mediaId}`, { headers });
  if (!metaResponse.ok) throw new MediaError('download_failed');
  const meta: any = await metaResponse.json();
  if (Number(meta?.file_size || 0) > maxBytes) throw new MediaError('too_large');
  const url = String(meta?.url || '');
  if (!isAllowedMediaUrl(url)) throw new MediaError('download_failed');

  const fileResponse = await fetchWithTimeout(fetchImpl, url, { headers });
  if (!fileResponse.ok) throw new MediaError('download_failed');
  const bytes = await readCapped(fileResponse, maxBytes);
  const mime = sniffMime(bytes, kind);
  if (!mime) throw new MediaError('bad_type');
  return { bytes, mime };
}

/** Convierte una respuesta del motor al formato de mensaje de la Graph API. */
export function toGraphMessage(to: string, reply: Reply) {
  if (reply.type === 'buttons') {
    return {
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: reply.text.slice(0, 1024) },
        action: {
          buttons: reply.buttons.slice(0, 3).map(button => ({
            type: 'reply',
            reply: { id: button.id.slice(0, 256), title: button.title.slice(0, 20) },
          })),
        },
      },
    };
  }
  return { messaging_product: 'whatsapp', to, type: 'text', text: { body: reply.text.slice(0, 4096), preview_url: false } };
}

export async function sendReplies(to: string, replies: Reply[], fetchImpl: FetchLike = fetch): Promise<string[]> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId || !/^\d{1,32}$/.test(phoneNumberId)) {
    throw new MediaError('not_configured');
  }
  const sentIds: string[] = [];
  // Secuencial: WhatsApp no garantiza el orden de mensajes enviados en paralelo.
  for (const reply of replies) {
    const response = await fetchWithTimeout(fetchImpl, `https://${GRAPH_HOST}/${graphVersion()}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(toGraphMessage(to, reply)),
    });
    if (!response.ok) {
      throw new Error(`Graph API respondió ${response.status}`);
    }
    const body: any = await response.json().catch(() => ({}));
    if (body?.messages?.[0]?.id) sentIds.push(String(body.messages[0].id));
  }
  return sentIds;
}
