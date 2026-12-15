import { getDb } from '../vercel/db.js';
import { isAdminUser, requireAuth } from '../vercel/auth.js';
import { rejectOversizedRequest, writeSecurityAudit } from '../vercel/security.js';
import { verifyChallenge } from './meta.js';
import { ensureWhatsAppSchema, listContacts, upsertContact } from './store.js';
import { MAX_WEBHOOK_BYTES, processWebhook } from './webhook.js';

/** Lee el cuerpo crudo: la firma HMAC de Meta se calcula sobre los bytes exactos. */
export async function readRawBody(req: any, maxBytes = MAX_WEBHOOK_BYTES): Promise<Buffer | null> {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.length > maxBytes ? null : req.rawBody;
  if (typeof req.on !== 'function' || req.readableEnded) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const normalizePhone = (value: unknown) => {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\d{8,15}$/.test(digits) ? digits : null;
};

let schemaReady: Promise<void> | null = null;
const ensureSchema = (sql: any) => {
  schemaReady ??= ensureWhatsAppSchema(sql).catch(error => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
};

async function handleContacts(req: any, res: any) {
  const sql = getDb();
  const user = await requireAuth(req, res, sql);
  if (!user) return;
  if (!isAdminUser(user)) {
    return res.status(403).json({ success: false, error: 'Solo administradores pueden gestionar números de WhatsApp' });
  }
  await ensureSchema(sql);
  if (req.method === 'GET') {
    return res.json({ success: true, data: await listContacts(sql) });
  }
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const telefono = normalizePhone(req.body?.telefono);
  const userId = String(req.body?.userId || '').trim();
  const activo = req.body?.activo !== false;
  if (!telefono || !userId || userId.length > 120) {
    return res.status(400).json({ success: false, error: 'Teléfono (8 a 15 dígitos, con código de país) y userId son obligatorios' });
  }
  try {
    await upsertContact(sql, telefono, userId, activo);
  } catch (error: any) {
    return res.status(400).json({ success: false, error: error?.message || 'No fue posible guardar el vínculo' });
  }
  await writeSecurityAudit(sql, {
    action: 'whatsapp_contact_upsert',
    entityType: 'cmms_wa_contactos',
    entityId: userId,
    userId: user.uuid_sync,
    outcome: 'success',
    details: { activo, telefonoFinal: telefono.slice(-4) },
  });
  return res.json({ success: true });
}

/** Despachado desde api/communications.ts (handler=whatsapp | whatsapp-contacts). */
export default async function whatsappHandler(req: any, res: any) {
  if (String(req.query?.handler || '') === 'whatsapp-contacts') return handleContacts(req, res);

  if (req.method === 'GET') {
    const challenge = verifyChallenge(req.query || {}, process.env.WHATSAPP_VERIFY_TOKEN || '');
    if (!challenge) return res.status(403).send('Forbidden');
    res.setHeader('Content-Type', 'text/plain');
    return res.status(200).send(challenge);
  }
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  if (rejectOversizedRequest(req, res, MAX_WEBHOOK_BYTES)) return;

  const rawBody = await readRawBody(req);
  if (!rawBody) return res.status(413).json({ success: false, error: 'Cuerpo inválido o demasiado grande' });

  const sql = getDb();
  await ensureSchema(sql);
  const outcome = await processWebhook(rawBody, req.headers?.['x-hub-signature-256'], { sql });
  return res.status(outcome.status).json({ success: outcome.status === 200 });
}
