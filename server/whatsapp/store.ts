/**
 * Persistencia del canal WhatsApp sobre Neon/PostgreSQL.
 *
 * IMPORTANTE: la columna `reports.data` guarda el registro completo tal como
 * lo sincroniza la app: { id, uuid_sync, cliente_id, sucursal_id,
 * orden_servicio_uuid, updated_at, data: { estado, generalData, machineData,
 * circuits, checklist, observaciones, galeria, ... } }. El bot escribe esa
 * misma envoltura para que el pull de los dispositivos lo muestre sin cambios.
 */
import { randomUUID } from 'node:crypto';
import { canWriteResource, isAdminUser } from '../vercel/auth.js';
import { privacyHash } from '../vercel/security.js';
import type {
  AnswerSource,
  AnswerValue,
  AssetRef,
  EnginePorts,
  OrderLookup,
  OrderRef,
  ReportRef,
  ReportSummary,
  SessionState,
  UserContext,
} from './engine.js';
import { MAX_PHOTOS, SESSION_TTL_MS, initialState } from './engine.js';

export type SqlClient = (strings: TemplateStringsArray, ...values: any[]) => Promise<any[]>;

/** Peso máximo por foto (bytes del binario) y total de la galería del informe. */
export const MAX_PHOTO_BYTES = 160 * 1024;
export const MAX_GALLERY_JSON_BYTES = 700 * 1024;
const PROCESSING_LOCK_MS = 60_000;
const OPEN_ORDER_STATES = ['abierto', 'en_progreso', 'completado'];

export async function ensureWhatsAppSchema(sql: SqlClient) {
  await sql`CREATE TABLE IF NOT EXISTS cmms_wa_contactos (
    telefono TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    activo BOOLEAN NOT NULL DEFAULT true,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`;
  await sql`CREATE TABLE IF NOT EXISTS cmms_wa_sesiones (
    telefono TEXT PRIMARY KEY,
    estado JSONB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    lock_until BIGINT
  )`;
  await sql`ALTER TABLE cmms_wa_sesiones ADD COLUMN IF NOT EXISTS lock_until BIGINT`;
  await sql`CREATE TABLE IF NOT EXISTS cmms_wa_mensajes (
    message_id TEXT PRIMARY KEY,
    telefono_hash TEXT NOT NULL,
    direccion TEXT NOT NULL,
    tipo TEXT NOT NULL,
    cuerpo TEXT,
    report_uuid TEXT,
    estado TEXT NOT NULL DEFAULT 'done',
    locked_until BIGINT,
    created_at BIGINT NOT NULL
  )`;
  await sql`CREATE INDEX IF NOT EXISTS idx_wa_contactos_user ON cmms_wa_contactos (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_wa_mensajes_created ON cmms_wa_mensajes (created_at)`;
}

// ---------------------------------------------------------------- mensajes

/**
 * Reclama un mensaje entrante para procesarlo. Devuelve false si ya fue
 * procesado o si otra ejecución lo tiene tomado (lock vigente). Un lock
 * vencido (función que murió a mitad) se puede volver a tomar.
 */
export async function claimInbound(sql: SqlClient, messageId: string, phone: string, tipo: string, now = Date.now()) {
  const rows = await sql`
    INSERT INTO cmms_wa_mensajes (message_id, telefono_hash, direccion, tipo, estado, locked_until, created_at)
    VALUES (${messageId}, ${privacyHash(phone)}, 'in', ${tipo}, 'processing', ${now + PROCESSING_LOCK_MS}, ${now})
    ON CONFLICT (message_id) DO UPDATE
      SET locked_until = EXCLUDED.locked_until
      WHERE cmms_wa_mensajes.estado = 'processing' AND cmms_wa_mensajes.locked_until < ${now}
    RETURNING message_id
  `;
  return rows.length > 0;
}

/** Libera un mensaje sin completarlo, para que el reintento de Meta lo procese. */
export async function releaseInbound(sql: SqlClient, messageId: string) {
  await sql`UPDATE cmms_wa_mensajes SET locked_until = 0 WHERE message_id = ${messageId} AND estado = 'processing'`;
}

export async function completeInbound(sql: SqlClient, messageId: string, cuerpo: string | null, reportUuid?: string) {
  await sql`
    UPDATE cmms_wa_mensajes
    SET estado = 'done', locked_until = NULL, cuerpo = ${cuerpo ? cuerpo.slice(0, 2000) : null}, report_uuid = ${reportUuid || null}
    WHERE message_id = ${messageId}
  `;
}

export async function logOutbound(sql: SqlClient, phone: string, ids: string[], reportUuid?: string) {
  const now = Date.now();
  for (const id of ids) {
    await sql`
      INSERT INTO cmms_wa_mensajes (message_id, telefono_hash, direccion, tipo, estado, report_uuid, created_at)
      VALUES (${id}, ${privacyHash(phone)}, 'out', 'reply', 'done', ${reportUuid || null}, ${now})
      ON CONFLICT (message_id) DO NOTHING
    `;
  }
}

// ---------------------------------------------------------------- contactos y usuario

export async function resolveUser(sql: SqlClient, phone: string): Promise<UserContext | null> {
  const rows = await sql`
    SELECT u.uuid_sync, u.nombre, u.perfil, u.data, u.cliente_id
    FROM cmms_wa_contactos c
    JOIN users u ON u.uuid_sync = c.user_id
    WHERE c.telefono = ${phone} AND c.activo = true
      AND COALESCE(u.activo, true) = true AND u.deleted_at IS NULL
    LIMIT 1
  `;
  const user = rows[0];
  if (!user) return null;
  const perfil = user.perfil || user.data?.rol || user.data?.perfil;
  const tenants = await sql`SELECT cliente_id FROM user_clientes WHERE user_id = ${user.uuid_sync}`;
  const clienteIds = Array.from(new Set([user.cliente_id, ...tenants.map((row: any) => row.cliente_id)].filter(Boolean))) as string[];
  return {
    userId: user.uuid_sync,
    nombre: String(user.nombre || user.data?.nombre || 'inspector').split(' ')[0],
    clienteIds,
    canWrite: canWriteResource({ perfil }, 'reports', 'insert'),
    isAdmin: isAdminUser({ perfil }),
  };
}

export async function listContacts(sql: SqlClient) {
  return sql`
    SELECT c.telefono, c.user_id, c.activo, c.updated_at, u.nombre
    FROM cmms_wa_contactos c LEFT JOIN users u ON u.uuid_sync = c.user_id
    ORDER BY c.updated_at DESC LIMIT 500
  `;
}

export async function upsertContact(sql: SqlClient, phone: string, userId: string, activo: boolean) {
  const users = await sql`SELECT 1 FROM users WHERE uuid_sync = ${userId} AND deleted_at IS NULL AND COALESCE(activo, true) = true LIMIT 1`;
  if (users.length === 0) throw new Error('El usuario no existe o está inactivo');
  const now = Date.now();
  await sql`
    INSERT INTO cmms_wa_contactos (telefono, user_id, activo, created_at, updated_at)
    VALUES (${phone}, ${userId}, ${activo}, ${now}, ${now})
    ON CONFLICT (telefono) DO UPDATE SET user_id = EXCLUDED.user_id, activo = EXCLUDED.activo, updated_at = EXCLUDED.updated_at
  `;
  // Reasignar o desactivar el número invalida la conversación en curso (otro usuario, otros clientes).
  await sql`DELETE FROM cmms_wa_sesiones WHERE telefono = ${phone}`;
}

// ---------------------------------------------------------------- sesión

const PHONE_LOCK_MS = 90_000;

/**
 * Toma un "lease" exclusivo sobre la sesión del teléfono, para que los
 * mensajes concurrentes (p. ej. un álbum de fotos) se procesen de a uno.
 * Crea la fila si no existe. Devuelve la versión actual o null si está tomada.
 */
export interface PhoneLock {
  version: number;
  /** Valor de lock_until escrito por esta ejecución: solo ella puede liberarlo. */
  token: number;
}

export async function acquirePhoneLock(sql: SqlClient, phone: string, now = Date.now()): Promise<PhoneLock | null> {
  const token = now + PHONE_LOCK_MS;
  const rows = await sql`
    INSERT INTO cmms_wa_sesiones (telefono, estado, version, updated_at, expires_at, lock_until)
    VALUES (${phone}, ${JSON.stringify(initialState())}::jsonb, 0, ${now}, 0, ${token})
    ON CONFLICT (telefono) DO UPDATE SET lock_until = EXCLUDED.lock_until
      WHERE cmms_wa_sesiones.lock_until IS NULL OR cmms_wa_sesiones.lock_until < ${now}
    RETURNING version
  `;
  return rows.length ? { version: Number(rows[0].version), token } : null;
}

/** Libera solo si el lease sigue siendo de esta ejecución. */
export async function releasePhoneLock(sql: SqlClient, phone: string, lock: PhoneLock) {
  await sql`UPDATE cmms_wa_sesiones SET lock_until = NULL WHERE telefono = ${phone} AND lock_until = ${lock.token}`;
}

export async function loadSession(sql: SqlClient, phone: string, now = Date.now()): Promise<{ state: SessionState; version: number }> {
  const rows = await sql`SELECT estado, version, expires_at FROM cmms_wa_sesiones WHERE telefono = ${phone}`;
  const row = rows[0];
  if (!row) return { state: initialState(), version: 0 };
  const expired = Number(row.expires_at) < now;
  const state = typeof row.estado === 'string' ? JSON.parse(row.estado) : row.estado;
  return { state: expired || !state?.step ? initialState() : state, version: Number(row.version) };
}

/** Guarda el estado y libera el lease, solo si la versión y el lease siguen siendo de esta ejecución. */
export async function saveSession(sql: SqlClient, phone: string, state: SessionState, lock: PhoneLock, now = Date.now()) {
  const rows = await sql`
    UPDATE cmms_wa_sesiones
    SET estado = ${JSON.stringify(state)}::jsonb, version = version + 1, updated_at = ${now},
        expires_at = ${now + SESSION_TTL_MS}, lock_until = NULL
    WHERE telefono = ${phone} AND version = ${lock.version} AND lock_until = ${lock.token}
    RETURNING version
  `;
  return rows.length > 0;
}

// ---------------------------------------------------------------- informe

const emptyCircuit = () => ({
  numCompressors: 1,
  pb: '', pa: '', te: '', tc: '', tsub: '', tsob: '',
  compressors: [{ rla: '', r: '', s: '', t: '' }],
});

const parseJson = (value: any) => (typeof value === 'string' ? JSON.parse(value) : value || {});

/** Aplica una respuesta sobre el payload interno del informe (función pura, testeable). */
export function applyAnswerToPayload(inner: any, value: AnswerValue, meta: { source: AnswerSource; transcript?: string }, at: string) {
  const next = { ...inner };
  switch (value.question) {
    case 1: {
      const checklist = { ...(next.checklist || {}) };
      const previous = checklist['0'] || checklist[0] || { findings: '', photos: [] };
      delete checklist[0];
      checklist['0'] = { ...previous, status: value.status, findings: value.findings, photos: previous.photos || [] };
      next.checklist = checklist;
      break;
    }
    case 2: {
      const circuits = Array.isArray(next.circuits) && next.circuits.length ? [...next.circuits] : [emptyCircuit()];
      circuits[0] = { ...circuits[0], pb: value.pb, pa: value.pa };
      next.circuits = circuits;
      break;
    }
    case 3: {
      const circuits = Array.isArray(next.circuits) && next.circuits.length ? [...next.circuits] : [emptyCircuit()];
      const compressors = Array.isArray(circuits[0].compressors) && circuits[0].compressors.length
        ? [...circuits[0].compressors]
        : [{ rla: '', r: '', s: '', t: '' }];
      compressors[0] = { ...compressors[0], r: value.r, s: value.s, t: value.t };
      circuits[0] = { ...circuits[0], compressors };
      next.circuits = circuits;
      break;
    }
    case 4:
      next.observaciones = value.text;
      break;
  }
  const whatsapp = { ...(next.whatsapp || {}) };
  const log = Array.isArray(whatsapp.respuestas) ? whatsapp.respuestas.slice(-49) : [];
  const { question, ...valor } = value;
  log.push({ pregunta: question, fuente: meta.source, transcripcion: meta.transcript, valor, at });
  whatsapp.respuestas = log;
  next.whatsapp = whatsapp;
  next.fechaSincronizacionLocal = at;
  return next;
}

export function summarizePayload(record: any, report: ReportRef): ReportSummary {
  const inner = record?.data && typeof record.data === 'object' ? record.data : {};
  const visual = inner.checklist?.['0'] || inner.checklist?.[0];
  const circuit = Array.isArray(inner.circuits) ? inner.circuits[0] : undefined;
  return {
    folio: report.folio,
    assetTag: report.assetTag,
    visual: visual ? { status: visual.status, findings: visual.findings } : undefined,
    pressures: circuit ? { pb: circuit.pb, pa: circuit.pa } : undefined,
    currents: circuit?.compressors?.[0] ? { r: circuit.compressors[0].r, s: circuit.compressors[0].s, t: circuit.compressors[0].t } : undefined,
    observaciones: inner.observaciones || '',
    photoCount: Array.isArray(inner.galeria) ? inner.galeria.length : 0,
  };
}

function isEditableRecord(record: any) {
  const inner = record?.data || {};
  const state = String(inner.estado || inner.status || 'borrador').toLowerCase();
  return !['finalizado', 'firmado', 'bloqueado'].includes(state);
}

const EDITABLE_STATE_SQL = ['finalizado', 'firmado', 'bloqueado'];

export function createSqlPorts(
  sql: SqlClient,
  options: { extractWithAI?: EnginePorts['extractWithAI']; user?: UserContext } = {},
): EnginePorts {
  const tenantAllowed = (clienteId: string) =>
    !options.user || options.user.isAdmin || options.user.clienteIds.includes(clienteId);
  const ensureOrderOpen = async (report: ReportRef) => {
    const rows = await sql`
      SELECT o.estado
      FROM reports r JOIN ordenes_servicio o ON o.uuid_sync = r.orden_servicio_uuid
      WHERE r.uuid_sync = ${report.uuid} AND r.deleted_at IS NULL AND o.deleted_at IS NULL
      LIMIT 1
    `;
    return rows.length > 0 && OPEN_ORDER_STATES.includes(String(rows[0].estado || 'abierto').toLowerCase());
  };

  /** Lee-modifica-escribe con control optimista sobre updated_at (3 intentos). */
  const mutateReport = async (report: ReportRef, mutate: (inner: any) => any) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = await sql`SELECT data, updated_at, cliente_id FROM reports WHERE uuid_sync = ${report.uuid} AND deleted_at IS NULL LIMIT 1`;
      // Informe eliminado o de un cliente al que el usuario ya no tiene acceso: no editable.
      if (!rows[0] || !tenantAllowed(rows[0].cliente_id)) return false;
      const record = parseJson(rows[0].data);
      if (!isEditableRecord(record) || !(await ensureOrderOpen(report))) return false;
      const now = Math.max(Date.now(), Number(rows[0].updated_at || 0) + 1);
      const nextRecord = { ...record, updated_at: now, data: mutate({ ...(record.data || {}) }) };
      const updated = await sql`
        UPDATE reports SET data = ${JSON.stringify(nextRecord)}::jsonb, updated_at = ${now}
        WHERE uuid_sync = ${report.uuid} AND updated_at = ${rows[0].updated_at}
        RETURNING uuid_sync
      `;
      if (updated.length) return true;
    }
    throw new Error('Conflicto de concurrencia al guardar el informe');
  };

  return {
    async findOrder(folio: string, user: UserContext): Promise<OrderLookup> {
      if (user.clienteIds.length === 0 && !user.isAdmin) return { ok: false, reason: 'forbidden' };
      const rows = await sql`
        SELECT uuid_sync, id, estado, cliente_id,
               COALESCE(data->>'sucursal_id', sucursal_id, data->'data'->'generalData'->>'sucursal') AS sucursal
        FROM ordenes_servicio
        WHERE (LOWER(id) = LOWER(${folio}) OR uuid_sync = ${folio}) AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 5
      `;
      const visible = rows.filter((row: any) => user.isAdmin || user.clienteIds.includes(row.cliente_id));
      if (rows.length === 0) return { ok: false, reason: 'not_found' };
      if (visible.length === 0) return { ok: false, reason: 'forbidden' };
      if (visible.length > 1) return { ok: false, reason: 'not_found' };
      const order = visible[0];
      if (!OPEN_ORDER_STATES.includes(String(order.estado || 'abierto').toLowerCase())) return { ok: false, reason: 'closed' };
      if (!order.sucursal) return { ok: false, reason: 'not_found' };
      return { ok: true, order: { uuid: order.uuid_sync, folio: order.id, clienteId: order.cliente_id, sucursalId: order.sucursal } };
    },

    async findAsset(order: OrderRef, tag: string): Promise<AssetRef | null> {
      const rows = await sql`
        SELECT a.tag, a.nombre, a.marca, a.modelo
        FROM assets a
        JOIN sucursales s ON s.id = a.sucursal_id AND s.cliente_id = ${order.clienteId}
        WHERE LOWER(a.tag) = LOWER(${tag})
          AND a.cliente_id = ${order.clienteId}
          AND (s.id = ${order.sucursalId} OR s.uuid_sync = ${order.sucursalId})
          AND a.deleted_at IS NULL AND COALESCE(a.estado, 'operativo') <> 'baja'
        LIMIT 1
      `;
      return rows[0] ? { tag: rows[0].tag, nombre: rows[0].nombre, marca: rows[0].marca || undefined, modelo: rows[0].modelo || undefined } : null;
    },

    async findResumableReport(order: OrderRef, tag: string, user: UserContext): Promise<ReportRef | null> {
      const rows = await sql`
        SELECT uuid_sync, id
        FROM reports
        WHERE cliente_id = ${order.clienteId}
          AND orden_servicio_uuid = ${order.uuid}
          AND deleted_at IS NULL
          AND data->'data'->>'origen' = 'whatsapp'
          AND data->'data'->'whatsapp'->>'usuarioId' = ${user.userId}
          AND data->'data'->'machineData'->>'tag' = ${tag}
          AND COALESCE(data->'data'->>'estado', 'borrador') <> ALL(${EDITABLE_STATE_SQL})
        ORDER BY updated_at DESC
        LIMIT 1
      `;
      return rows[0] ? { uuid: rows[0].uuid_sync, folio: rows[0].id, assetTag: tag } : null;
    },

    async createReport(order: OrderRef, asset: AssetRef, user: UserContext): Promise<ReportRef> {
      const assetRows = await sql`
        SELECT tipo, tag, marca, modelo, serie, refrigerante, capacidad, voltaje
        FROM assets WHERE tag = ${asset.tag} AND cliente_id = ${order.clienteId} AND deleted_at IS NULL LIMIT 1
      `;
      const a = assetRows[0] || {};
      const uuid = randomUUID();
      const folio = `INF-BOR-${uuid.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase()}`;
      const now = Date.now();
      const iso = new Date(now).toISOString();
      const record = {
        id: folio,
        uuid_sync: uuid,
        cliente_id: order.clienteId,
        sucursal_id: order.sucursalId,
        orden_servicio_uuid: order.uuid,
        creado_por: user.userId,
        updated_at: now,
        created_at: now,
        data: {
          estado: 'borrador',
          status: 'borrador',
          generalData: {
            cliente: order.clienteId,
            sucursal: order.sucursalId,
            region: '',
            direccion: '',
            fecha: iso.slice(0, 10),
            tecnico: user.nombre,
            nombreCliente: '',
            tipoServicio: 'Preventivo',
            folio,
          },
          machineData: {
            tipo: a.tipo || '',
            tag: a.tag || asset.tag,
            marca: a.marca || '',
            modelo: a.modelo || '',
            serie: a.serie || '',
            refrigerante: a.refrigerante || '',
            capacidad: a.capacidad || '',
            voltaje: a.voltaje || '',
          },
          circuits: [emptyCircuit()],
          checklist: {},
          observaciones: '',
          galeria: [],
          firmas: { tecnico: '' },
          origen: 'whatsapp',
          whatsapp: {
            usuarioId: user.userId,
            iniciadoAt: iso,
            cerradoEnChatAt: null,
            requiereRevision: true,
            respuestas: [],
          },
          fechaSincronizacionLocal: iso,
        },
      };
      await sql`
        INSERT INTO reports (uuid_sync, id, data, updated_at, created_at, cliente_id, sucursal_id, orden_servicio_uuid)
        VALUES (${uuid}, ${folio}, ${JSON.stringify(record)}::jsonb, ${now}, ${now}, ${order.clienteId}, ${order.sucursalId}, ${order.uuid})
      `;
      return { uuid, folio, assetTag: record.data.machineData.tag };
    },

    async saveAnswer(report, value, meta) {
      const ok = await mutateReport(report, inner => applyAnswerToPayload(inner, value, meta, new Date().toISOString()));
      return ok ? 'ok' : 'not_editable';
    },

    async addPhoto(report, photo) {
      const now = Date.now();
      const item = JSON.stringify([{ src: photo.dataUrl, desc: photo.caption || 'Evidencia WhatsApp' }]);
      // Atómico: varias fotos de un álbum llegan como webhooks concurrentes.
      const rows = await sql`
        UPDATE reports
        SET data = jsonb_set(
              jsonb_set(data, '{updated_at}', to_jsonb(GREATEST(${now}::bigint, updated_at + 1))),
              '{data,galeria}',
              COALESCE(data->'data'->'galeria', '[]'::jsonb) || ${item}::jsonb
            ),
            updated_at = GREATEST(${now}::bigint, updated_at + 1)
        WHERE uuid_sync = ${report.uuid}
          AND deleted_at IS NULL
          AND (${options.user ? Boolean(options.user.isAdmin) : true} OR cliente_id = ANY(${options.user?.clienteIds ?? []}))
          AND COALESCE(data->'data'->>'estado', 'borrador') <> ALL(${EDITABLE_STATE_SQL})
          AND jsonb_array_length(COALESCE(data->'data'->'galeria', '[]'::jsonb)) < ${MAX_PHOTOS}
          AND EXISTS (
            SELECT 1 FROM ordenes_servicio o
            WHERE o.uuid_sync = reports.orden_servicio_uuid AND o.deleted_at IS NULL
              AND COALESCE(o.estado, 'abierto') IN ('abierto', 'en_progreso', 'completado')
          )
          AND octet_length(COALESCE(data->'data'->'galeria', '[]'::jsonb)::text) + ${item.length} <= ${MAX_GALLERY_JSON_BYTES}
        RETURNING jsonb_array_length(data->'data'->'galeria') AS total
      `;
      return rows[0] ? Number(rows[0].total) : null;
    },

    async closeReport(report) {
      const at = new Date().toISOString();
      const ok = await mutateReport(report, inner => ({
        ...inner,
        whatsapp: { ...(inner.whatsapp || {}), cerradoEnChatAt: at, requiereRevision: true },
      }));
      return ok ? 'ok' : 'not_editable';
    },

    async getSummary(report) {
      const rows = await sql`SELECT data FROM reports WHERE uuid_sync = ${report.uuid} LIMIT 1`;
      return summarizePayload(parseJson(rows[0]?.data), report);
    },

    extractWithAI: options.extractWithAI,
  };
}
