import Dexie, { Table } from 'dexie';

export type SyncStatus = 'synced' | 'pending_insert' | 'pending_update' | 'pending_delete' | 'failed' | 'conflicted';

export interface LocalBase {
  uuid_sync: string;
  id?: string;
  updated_at: number;
  sync_status: SyncStatus;
  version?: number;
  retry_count?: number;
  last_synced_at?: number;
  deleted_at?: number;
}

export interface LocalActivo extends LocalBase {
  id: string;
  tag: string;
  nombre: string;
  tipo: string;
  marca: string;
  modelo: string;
  serie: string;
  ubicacion: string;
  area: string;
  capacidad: string;
  voltaje: string;
  corriente: string;
  refrigerante: string;
  fecha_instalacion: string;
  vida_util: number;
  estado: 'operativo' | 'falla' | 'mantenimiento' | 'baja';
  ultimo_mantenimiento: string;
  proximo_mantenimiento: string;
  frecuencia_mantenimiento?: string;
  horas_operacion: number;
  tecnicos: string[];
  notas: string;
  cliente_id?: string;
  sucursal_id?: string;
}

export interface LocalTicket extends LocalBase {
  id: string;
  titulo: string;
  descripcion: string;
  prioridad: string;
  estado: string;
  equipo_tag: string;
  cliente_id: string;
  creado_por: string;
  asignado_a: string;
  fecha_creacion: string;
  ubicacionGeografica?: { lat: number, lng: number };
  imagenes?: string[];
}

export interface LocalMantenimiento extends LocalBase {
  id: string;
  equipo_tag: string;
  tecnico: string;
  tecnico_id?: string;
  tipo: string;
  fecha: string;
  proxima_fecha?: string;
  estado: string;
  hallazgos: string;
  descripcion?: string; // Originally acciones
  repuestos: string;
  ubicacionGeografica?: { lat: number, lng: number };
  cliente_id?: string;
}

export interface LocalCliente extends LocalBase {
  id: string;
  nombre: string;
  rut?: string;
  empresa: string;
  email: string;
  telefono: string;
  direccion: string;
  contacto_nombre?: string;
  contacto_correo?: string;
  contacto_cargo?: string;
  region?: string;
  activo?: boolean;
  logo_base64?: string;
  logo_mime?: 'image/png' | 'image/jpeg' | 'image/webp';
  logo_nombre?: string;
  data?: string | Record<string, unknown>;
}

export interface LocalUsuario extends LocalBase {
  id: string;
  nombre: string;
  email: string;
  rol: string;
  activo: boolean;
  cliente_id?: string;
  cliente_ids?: string[];
}

export interface LocalUserCliente extends LocalBase {
  id: string;
  user_id: string;
  cliente_id: string;
  created_at: number;
}

export interface LocalSucursal extends LocalBase {
  id: string;
  nombre: string;
  tipo?: string;
  codigo?: string;
  cliente_id: string;
  direccion: string;
  ciudad: string;
  region: string;
  activo?: boolean;
  contacto_nombre?: string;
  contacto_correo?: string;
  contacto_cargo?: string;
}

export interface LocalInforme extends LocalBase {
  id: string;
  cliente_id: string;
  sucursal_id: string;
  orden_servicio_uuid: string;
  creado_por?: string;
  data: any;
}

export interface LocalEvento extends LocalBase {
  id: string;
  data: any;
}

export interface LocalCatalogAssetType extends LocalBase {
  id: string;
  codigo: string;
  descripcion: string;
  activo: boolean;
}

export interface LocalInventario extends LocalBase {
  id: string;
  categoria: 'maquinas' | 'instrumentos' | 'vehiculos' | 'insumos' | 'materiales_repuestos';
  codigo: string;
  nombre: string;
  stock: number;
  unidad: string;
  cliente_id: string;
  marca?: string;
  modelo?: string;
  estado?: string;
  asignado_a?: string;
  data?: any;
}

export interface LocalOrdenServicio extends LocalBase {
  id: string;
  estado: string;
  draft_key: string;
  data: any;
  cliente_id?: string;
  sucursal_id?: string;
}

export interface LocalSetting {
  key: string;
  value: string;
  updated_at: number;
  sync_status: SyncStatus;
}

export interface SyncOperation {
  id?: number;
  table: string;
  uuid_sync: string;
  operation: 'insert' | 'update' | 'delete';
  data: any;
  timestamp: number;
  retry_count?: number;
  last_error?: string;
  next_retry_at?: number;
  locked_at?: number;
  created_at?: number;
}

export interface AuditLog {
  id?: string;
  action: string;
  userId: string;
  details: string;
  timestamp: number;
  cliente_id?: string;
}

export interface LocalObra extends LocalBase {
  id: string;
  cliente_id: string;
  /** Número de obra 000-999 dentro del cliente. */
  numero: string;
  nombre: string;
  sucursal_id?: string;
  estado: 'activa' | 'cerrada';
  /** Estado del libro: 'cerrado' lo vuelve de solo lectura. */
  libro_estado?: 'abierto' | 'cerrado';
}

export interface LocalParticipanteObra extends LocalBase {
  id: string;
  cliente_id: string;
  obra_id: string;
  usuario_id: string;
  correo: string;
  nombre?: string;
  empresa?: string;
  rol: 'cliente' | 'inspector' | 'contratista' | 'supervisor';
  especialidad?: string;
  activo?: boolean;
}

/**
 * Anotación del libro. Sin conexión queda como borrador firmado: sin folio ni hash
 * hasta que el servidor los asigne al sincronizar (R26).
 */
export interface LocalAnotacion extends LocalBase {
  id: string;
  cliente_id: string;
  obra_id: string;
  tipo: 'ito' | 'correccion' | 'instruccion' | 'consulta' | 'respuesta' | 'hecho_relevante' | 'recepcion';
  texto: string;
  autor_id: string;
  autor_rol: 'cliente' | 'inspector' | 'contratista' | 'supervisor';
  destinatarios: string[];
  plazo?: number | null;
  pide_respuesta?: boolean;
  referencia_uuid?: string | null;
  escrito_en: number;
  folio?: number;
  hash?: string;
  hash_anterior?: string;
  recibido_en?: number;
}

export interface LocalAcuse extends LocalBase {
  id: string;
  cliente_id: string;
  obra_id: string;
  anotacion_uuid: string;
  usuario_id: string;
  acusado_en: number;
}

export interface LocalBlob {
  uuid_sync: string;
  blob: Blob;
  mime_type: string;
  metadata?: any;
  created_at: number;
}

export class CMMSDatabase extends Dexie {
  assets!: Table<LocalActivo>;
  work_orders!: Table<LocalTicket>;
  preventive_maintenance!: Table<LocalMantenimiento>;
  clients!: Table<LocalCliente>;
  users!: Table<LocalUsuario>;
  user_clientes!: Table<LocalUserCliente>;
  branches!: Table<LocalSucursal>;
  catalog_asset_types!: Table<LocalCatalogAssetType>;
  ordenes_servicio!: Table<LocalOrdenServicio>;
  settings!: Table<LocalSetting>;
  reports!: Table<LocalInforme>;
  events!: Table<LocalEvento>;
  inventory!: Table<LocalInventario>;
  sync_queue!: Table<SyncOperation>;
  audit_logs!: Table<AuditLog>;
  blobs!: Table<LocalBlob>;
  obras!: Table<LocalObra>;
  participantes_obra!: Table<LocalParticipanteObra>;
  anotaciones!: Table<LocalAnotacion>;
  anotacion_acuses!: Table<LocalAcuse>;

  constructor() {
    super('CMMS_LocalDB_v11');
    const schema = {
      assets: 'uuid_sync, tag, cliente_id, sucursal_id, sync_status, updated_at, estado',
      work_orders: 'uuid_sync, id, equipo_tag, cliente_id, sync_status, updated_at, estado',
      preventive_maintenance: 'uuid_sync, id, equipo_tag, cliente_id, sync_status, updated_at, estado',
      clients: 'uuid_sync, id, sync_status, updated_at',
      users: 'uuid_sync, id, email, sync_status, updated_at',
      user_clientes: 'uuid_sync, id, [user_id+cliente_id], user_id, cliente_id, sync_status, updated_at',
      branches: 'uuid_sync, id, codigo, cliente_id, sync_status, updated_at',
      catalog_asset_types: 'uuid_sync, codigo, sync_status, updated_at',
      ordenes_servicio: 'uuid_sync, id, draft_key, cliente_id, sync_status, updated_at',
      settings: 'key, sync_status, updated_at',
      reports: 'uuid_sync, id, cliente_id, sucursal_id, orden_servicio_uuid, [cliente_id+orden_servicio_uuid], creado_por, sync_status, updated_at',
      events: 'uuid_sync, id, sync_status, updated_at',
      inventory: 'uuid_sync, id, categoria, cliente_id, sync_status, updated_at',
      sync_queue: '++id, table, uuid_sync, operation, [uuid_sync+operation], timestamp',
      audit_logs: '++id, action, userId, cliente_id, timestamp',
      blobs: 'uuid_sync, created_at'
    };
    
    this.version(10).stores(schema);
    this.version(11).stores(schema);
    this.version(12).stores(schema).upgrade(async transaction => {
      const now = Date.now();
      const entityTables = [
        'assets',
        'work_orders',
        'preventive_maintenance',
        'clients',
        'users',
        'branches',
        'catalog_asset_types',
        'ordenes_servicio',
        'reports',
        'events',
        'inventory'
      ];

      for (const tableName of entityTables) {
        await transaction.table(tableName).toCollection().modify((record: any) => {
          record.uuid_sync ||= crypto.randomUUID();
          record.id ||= record.tag || record.codigo || `PEND-${record.uuid_sync}`;
        });
      }

      await transaction.table('users').toCollection().modify((record: any) => {
        delete record.pin;
      });

      const normalizeWorkOrderState = (record: any) => {
        const current = record.estado || record.data?.estado || record.data?.generalData?.estado || 'abierto';
        const aliases: Record<string, string> = {
          abierta: 'abierto',
          completada: 'completado',
          firmada: 'firmado'
        };
        const normalized = aliases[current] || current;
        record.estado = ['abierto', 'en_progreso', 'completado', 'firmado', 'cerrado'].includes(normalized)
          ? normalized
          : 'abierto';
        if (record.data && typeof record.data === 'object') {
          record.data.estado = record.estado;
        }
      };

      await transaction.table('work_orders').toCollection().modify(normalizeWorkOrderState);
      await transaction.table('ordenes_servicio').toCollection().modify(normalizeWorkOrderState);

      const users = await transaction.table('users').toArray();
      for (const user of users) {
        const clienteIds = Array.from(new Set([
          ...(Array.isArray(user.cliente_ids) ? user.cliente_ids : []),
          ...(user.cliente_id ? [user.cliente_id] : [])
        ]));
        for (const clienteId of clienteIds) {
          const uuid = `UC-${user.uuid_sync}-${clienteId}`;
          await transaction.table('user_clientes').put({
            uuid_sync: uuid,
            id: uuid,
            user_id: user.uuid_sync,
            cliente_id: clienteId,
            created_at: now,
            updated_at: now,
            sync_status: 'synced'
          });
        }
      }
    });
    this.version(13).stores(schema).upgrade(async transaction => {
      const obsoleteUsers = await transaction.table('users')
        .filter((record: any) => String(record.rol || '').toLowerCase() === 'programador')
        .toArray();
      for (const obsoleteUser of obsoleteUsers) {
        await transaction.table('user_clientes')
          .where('user_id')
          .equals(obsoleteUser.uuid_sync)
          .delete();
        await transaction.table('users').delete(obsoleteUser.uuid_sync);
      }
    });
    this.version(14).stores(schema).upgrade(async transaction => {
      const resetTables = [
        'assets',
        'work_orders',
        'preventive_maintenance',
        'clients',
        'users',
        'user_clientes',
        'branches',
        'catalog_asset_types',
        'ordenes_servicio',
        'settings',
        'reports',
        'events',
        'inventory',
        'sync_queue',
        'audit_logs',
        'blobs'
      ];

      for (const tableName of resetTables) {
        await transaction.table(tableName).clear();
      }
    });
    this.version(15).stores(schema).upgrade(async transaction => {
      // Los informes previos al modelo OS 1:N no tienen un padre confiable.
      // La limpieza fue autorizada como migración única; el resto de los datos
      // operacionales se conserva intacto.
      await transaction.table('reports').clear();
      await transaction.table('sync_queue')
        .filter((operation: any) => operation.table === 'reports')
        .delete();
    });
    this.version(16).stores(schema).upgrade(async transaction => {
      // Reinicio QA 2026-08-12: descartar datos y colas anteriores para que una
      // PWA instalada no vuelva a subir registros eliminados del servidor.
      const resetTables = [
        'assets', 'work_orders', 'preventive_maintenance', 'clients', 'users',
        'user_clientes', 'branches', 'catalog_asset_types', 'ordenes_servicio',
        'settings', 'reports', 'events', 'inventory', 'sync_queue', 'audit_logs',
        'blobs'
      ];
      for (const tableName of resetTables) {
        await transaction.table(tableName).clear();
      }
    });

    // v17: Libro de Obra. Solo agrega tablas; no limpia ni migra datos existentes.
    // Se declara un esquema nuevo para no alterar las versiones 10 a 16, que comparten `schema`.
    const schemaV17 = {
      ...schema,
      obras: 'uuid_sync, id, cliente_id, numero, sync_status, updated_at',
      participantes_obra: 'uuid_sync, id, cliente_id, obra_id, usuario_id, [obra_id+usuario_id], sync_status, updated_at',
      anotaciones: 'uuid_sync, id, cliente_id, obra_id, folio, tipo, [obra_id+folio], sync_status, updated_at',
      anotacion_acuses: 'uuid_sync, id, cliente_id, obra_id, anotacion_uuid, usuario_id, [anotacion_uuid+usuario_id], sync_status, updated_at'
    };
    this.version(17).stores(schemaV17);

    // La carga inicial proviene del servidor. Evitar registros locales sintéticos
    // que luego aparezcan duplicados al sincronizar con Neon.
    this.on('populate', async () => undefined);
  }
}

export const db = new CMMSDatabase();

export async function clearTenantOperationalCache() {
  const tables = [
    db.assets,
    db.work_orders,
    db.preventive_maintenance,
    db.branches,
    db.catalog_asset_types,
    db.ordenes_servicio,
    db.settings,
    db.reports,
    db.events,
    db.inventory,
    db.audit_logs,
    // db.blobs ya no se limpia al cambiar de cliente: con la decisión de guardar las fotos solo en el
    // equipo (docs/PLAN_EDITOR_IMAGENES.md, sección 13), borrarlas aquí las perdería para siempre.
    db.obras,
    db.participantes_obra,
    db.anotaciones,
    db.anotacion_acuses
  ];
  await db.transaction('rw', tables, async () => {
    await Promise.all(tables.map((table) => table.clear()));
  });
}
