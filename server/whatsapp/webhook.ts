/**
 * Orquestación del webhook: valida la firma, deduplica, serializa por
 * teléfono, ejecuta el motor y envía las respuestas.
 */
import { consumeRateLimit, privacyHash } from '../vercel/security.js';
import { extractAnswer, transcribeAudio } from './ai.js';
import { handleMessage, type EngineInput, type Reply, type SessionState } from './engine.js';
import {
  MediaError,
  downloadMedia,
  extractMessages,
  sendReplies,
  verifySignature,
  type IncomingMessage,
} from './meta.js';
import {
  MAX_PHOTO_BYTES,
  acquirePhoneLock,
  claimInbound,
  completeInbound,
  createSqlPorts,
  loadSession,
  logOutbound,
  releaseInbound,
  releasePhoneLock,
  resolveUser,
  saveSession,
  type PhoneLock,
  type SqlClient,
} from './store.js';

export const MAX_WEBHOOK_BYTES = 1024 * 1024;
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_AGE_MS = 24 * 60 * 60 * 1000;
const LOCK_RETRIES = 8;
const LOCK_WAIT_MS = 400;
const IGNORED_TYPES = new Set(['reaction', 'system', 'ephemeral', 'unknown', 'errors']);

export interface WebhookDeps {
  sql: SqlClient;
  send?: (to: string, replies: Reply[]) => Promise<string[]>;
  download?: typeof downloadMedia;
  transcribe?: typeof transcribeAudio;
  extract?: typeof extractAnswer;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type WebhookOutcome = { status: 200 | 401 | 400 | 503; processed: number; deferred: number };

export function webhookSecret() {
  return process.env.WHATSAPP_APP_SECRET || '';
}

/** Firma obligatoria. Solo en desarrollo se puede desactivar explícitamente. */
export function signatureRequired() {
  return !(process.env.NODE_ENV !== 'production' && process.env.WHATSAPP_ALLOW_UNSIGNED === '1');
}

export async function processWebhook(rawBody: Buffer, signatureHeader: unknown, deps: WebhookDeps): Promise<WebhookOutcome> {
  if (signatureRequired()) {
    const secret = webhookSecret();
    if (!secret) return { status: 503, processed: 0, deferred: 0 };
    if (!verifySignature(rawBody, signatureHeader, secret)) return { status: 401, processed: 0, deferred: 0 };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, processed: 0, deferred: 0 };
  }
  let processed = 0;
  let deferred = 0;
  for (const message of extractMessages(payload)) {
    const result = await processMessage(message, deps);
    if (result === 'deferred') {
      // Se corta el lote para no procesar mensajes posteriores antes que este:
      // Meta reintenta todo y lo ya procesado se omite por idempotencia.
      deferred++;
      break;
    }
    if (result === 'done') processed++;
  }
  // 503 pide a Meta reintentar el lote; lo ya procesado se omite por idempotencia.
  return { status: deferred > 0 ? 503 : 200, processed, deferred };
}

/** Errores transitorios (BD, red) antes de responder: se libera el mensaje y Meta reintenta. */
async function processMessage(message: IncomingMessage, deps: WebhookDeps): Promise<'done' | 'skipped' | 'deferred'> {
  let claimed = false;
  try {
    return await processClaimed(message, deps, () => { claimed = true; });
  } catch (error) {
    console.error('[whatsapp] error transitorio, se reintentará:', (error as Error)?.message);
    if (claimed) await releaseInbound(deps.sql, message.id).catch(() => undefined);
    return 'deferred';
  }
}

async function processClaimed(
  message: IncomingMessage,
  deps: WebhookDeps,
  markClaimed: () => void,
): Promise<'done' | 'skipped' | 'deferred'> {
  const { sql } = deps;
  const now = deps.now?.() ?? Date.now();
  if (now - message.timestamp > MAX_MESSAGE_AGE_MS) return 'skipped';

  // Límite por teléfono antes de cualquier otra consulta (abuso / costo).
  const rate = await consumeRateLimit(sql, 'wa-msg', message.from, 30, 60_000);
  if (!rate.allowed) return 'skipped';

  if (!(await claimInbound(sql, message.id, message.from, message.type, now))) return 'skipped';
  markClaimed();

  // Reacciones y similares no son parte de la conversación: se ignoran sin responder.
  if (message.type === 'unsupported' && IGNORED_TYPES.has(message.original)) {
    await completeInbound(sql, message.id, null);
    return 'done';
  }

  const user = await resolveUser(sql, message.from);
  if (!user) {
    // Número no autorizado: silencio (evita enumeración y costos). Solo se registra el hash.
    console.warn('[whatsapp] número no autorizado', privacyHash(message.from).slice(0, 12));
    await completeInbound(sql, message.id, null);
    return 'done';
  }

  let lock: PhoneLock | null = null;
  for (let attempt = 0; attempt < LOCK_RETRIES && lock === null; attempt++) {
    lock = await acquirePhoneLock(sql, message.from, deps.now?.() ?? Date.now());
    if (lock === null) await (deps.sleep ?? defaultSleep)(LOCK_WAIT_MS);
  }
  if (lock === null) {
    await releaseInbound(sql, message.id);
    return 'deferred';
  }

  let state: SessionState | undefined;
  let replies: Reply[] = [];
  let logBody: string | null = null;
  try {
    const session = await loadSession(sql, message.from, deps.now?.() ?? Date.now());
    const input = await toEngineInput(message, deps);
    logBody = message.type === 'text' ? message.text : input.kind === 'audio' ? input.transcript : message.type;
    if (session.version !== lock.version) throw new Error('versión de sesión inesperada');
    const ports = createSqlPorts(sql, { extractWithAI: deps.extract ?? extractAnswer, user });
    const result = await handleMessage(session.state, input, user, ports);
    state = result.state;
    replies = result.replies;
    const saved = await saveSession(sql, message.from, state, lock);
    if (!saved) {
      // El lease venció y otra ejecución tomó la sesión: no se informa un avance que no quedó guardado.
      console.warn('[whatsapp] la sesión cambió durante el procesamiento');
      state = undefined;
      replies = [{ type: 'text', text: 'Tu mensaje llegó mientras procesaba otro. Revisa con *ESTADO* y repite tu respuesta si no quedó registrada.' }];
    }
  } catch (error) {
    console.error('[whatsapp] error procesando mensaje:', (error as Error)?.message);
    replies = [{ type: 'text', text: 'No pude procesar tu mensaje. Intenta de nuevo en unos segundos.' }];
  } finally {
    await releasePhoneLock(sql, message.from, lock).catch(() => undefined);
  }

  await completeInbound(sql, message.id, logBody, state?.report?.uuid);
  if (replies.length) {
    try {
      const ids = await (deps.send ?? sendReplies)(message.from, replies);
      await logOutbound(sql, message.from, ids, state?.report?.uuid);
    } catch (error) {
      console.error('[whatsapp] no se pudo enviar la respuesta:', (error as Error)?.message);
    }
  }
  return 'done';
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const MEDIA_ERRORS: Record<string, string> = {
  too_large: 'El archivo es demasiado pesado (fotos: máx. 160 KB; audios: máx. 5 minutos). Envía la foto en calidad estándar de WhatsApp, no HD, o agrégala después desde la app.',
  bad_type: 'Formato no permitido. Envía fotos JPEG/PNG/WebP o notas de voz.',
  download_failed: 'No pude descargar el archivo desde WhatsApp. Intenta enviarlo de nuevo.',
  not_configured: 'La recepción de archivos no está configurada. Avisa al administrador.',
};

async function toEngineInput(message: IncomingMessage, deps: WebhookDeps): Promise<EngineInput> {
  const download = deps.download ?? downloadMedia;
  switch (message.type) {
    case 'text':
      return { kind: 'text', text: message.text };
    case 'button':
      return { kind: 'button', id: message.buttonId, title: message.title };
    case 'audio': {
      try {
        const media = await download(message.mediaId, 'audio', MAX_AUDIO_BYTES);
        return { kind: 'audio', transcript: await (deps.transcribe ?? transcribeAudio)(media.bytes, media.mime) };
      } catch (error) {
        if (!(error instanceof MediaError)) console.error('[whatsapp] audio:', (error as Error)?.message);
        return { kind: 'audio', transcript: null };
      }
    }
    case 'image':
      return {
        kind: 'image',
        load: async () => {
          try {
            const media = await download(message.mediaId, 'image', MAX_PHOTO_BYTES);
            const dataUrl = `data:${media.mime};base64,${Buffer.from(media.bytes).toString('base64')}`;
            return { dataUrl, caption: message.caption };
          } catch (error) {
            const code = error instanceof MediaError ? error.code : 'download_failed';
            return { error: MEDIA_ERRORS[code] };
          }
        },
      };
    default:
      return { kind: 'unsupported' };
  }
}
