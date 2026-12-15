/**
 * Archivos del equipo (fotos, copias editadas, planos) — docs/PLAN_EDITOR_IMAGENES.md, sección 13.
 *
 * Decisión del propietario (2026-12-15): las fotos quedan solo en el equipo y lo que se sincroniza es el PDF.
 * Por eso viven en una base IndexedDB propia, separada de CMMS_LocalDB_v11:
 *  - cerrar sesión o invalidarla borra la base operativa (`db.delete()`), pero no esta;
 *  - cambiar de cliente limpia la caché operativa, pero no esta.
 * Cada archivo queda asociado al usuario que lo creó y al cliente; la pantalla solo muestra los del
 * usuario con sesión y el cliente activo. Quien tenga acceso al navegador con herramientas de desarrollo
 * podría leerlos: es el costo aceptado de no subir las fotos.
 *
 * Los registros de la aplicación guardan solo la referencia `local:<uuid>`.
 */
import Dexie, { Table } from 'dexie';
import { nombreUnico, normalizarCarpeta, siguienteEdicion } from './nombres';

export const PREFIJO_REFERENCIA = 'local:';

export interface ArchivoLocal {
  uuid: string;
  nombre: string;
  carpeta: string;
  contenido: Blob;
  tipo: string;
  tamano: number;
  usuario_id: string;
  cliente_id: string;
  /** Documento al que pertenece: `informe:<uuid>`, `ticket:<uuid>`, `ito:<uuid>`. */
  documento_ref?: string;
  /** Si es una copia editada, el archivo del que salió. */
  original_uuid?: string;
  edicion?: number;
  /** Documento de edición del editor (figuras, recorte, rotación). */
  documento_edicion?: unknown;
  /** Verdadero cuando la foto ya quedó dentro de un PDF sincronizado. */
  en_pdf?: boolean;
  creado_en: number;
  actualizado_en: number;
}

class ArchivosDB extends Dexie {
  archivos!: Table<ArchivoLocal, string>;

  constructor() {
    super('CMMS_ArchivosLocales');
    this.version(1).stores({
      archivos: 'uuid, [usuario_id+cliente_id], carpeta, [carpeta+nombre], original_uuid, documento_ref, creado_en'
    });
  }
}

export const archivosDB = new ArchivosDB();

export const referenciaDe = (uuid: string) => `${PREFIJO_REFERENCIA}${uuid}`;
export const uuidDeReferencia = (ref: string) =>
  ref.startsWith(PREFIJO_REFERENCIA) ? ref.slice(PREFIJO_REFERENCIA.length) : null;

export interface Propietario {
  usuario_id: string;
  cliente_id: string;
}

export async function listarArchivos(p: Propietario): Promise<ArchivoLocal[]> {
  const filas = await archivosDB.archivos.where('[usuario_id+cliente_id]').equals([p.usuario_id, p.cliente_id]).toArray();
  return filas.sort((a, b) => b.creado_en - a.creado_en);
}

async function nombresEnCarpeta(carpeta: string, excepto?: string): Promise<string[]> {
  const filas = await archivosDB.archivos.where('carpeta').equals(carpeta).toArray();
  return filas.filter((f) => f.uuid !== excepto).map((f) => f.nombre);
}

export interface NuevoArchivo extends Propietario {
  contenido: Blob;
  nombre: string;
  carpeta: string;
  documento_ref?: string;
}

/** Guarda un archivo nuevo. Si el nombre ya existe en la carpeta, lo hace único. */
export async function guardarArchivo(a: NuevoArchivo): Promise<ArchivoLocal> {
  const carpeta = normalizarCarpeta(a.carpeta);
  return archivosDB.transaction('rw', archivosDB.archivos, async () => {
    const nombre = nombreUnico(a.nombre, await nombresEnCarpeta(carpeta));
    const ahora = Date.now();
    const fila: ArchivoLocal = {
      uuid: crypto.randomUUID(),
      nombre,
      carpeta,
      contenido: a.contenido,
      tipo: a.contenido.type || 'application/octet-stream',
      tamano: a.contenido.size,
      usuario_id: a.usuario_id,
      cliente_id: a.cliente_id,
      documento_ref: a.documento_ref,
      creado_en: ahora,
      actualizado_en: ahora
    };
    await archivosDB.archivos.add(fila);
    return fila;
  });
}

/**
 * Guarda una copia editada. El original no se modifica nunca.
 * Devuelve la copia con su número de edición (ed1, ed2…) asignado.
 */
export async function guardarCopiaEditada(
  originalUuid: string,
  datos: { contenido: Blob; nombre: string; carpeta: string; documento_edicion?: unknown }
): Promise<ArchivoLocal> {
  return archivosDB.transaction('rw', archivosDB.archivos, async () => {
    const original = await archivosDB.archivos.get(originalUuid);
    if (!original) throw new Error('El archivo original ya no está en este equipo');
    const raiz = original.original_uuid || original.uuid;
    const hermanas = await archivosDB.archivos.where('original_uuid').equals(raiz).toArray();
    const edicion = siguienteEdicion(hermanas.map((h) => h.edicion));
    const carpeta = normalizarCarpeta(datos.carpeta);
    const nombre = nombreUnico(datos.nombre, await nombresEnCarpeta(carpeta));
    const ahora = Date.now();
    const copia: ArchivoLocal = {
      uuid: crypto.randomUUID(),
      nombre,
      carpeta,
      contenido: datos.contenido,
      tipo: datos.contenido.type || original.tipo,
      tamano: datos.contenido.size,
      usuario_id: original.usuario_id,
      cliente_id: original.cliente_id,
      documento_ref: original.documento_ref,
      original_uuid: raiz,
      edicion,
      documento_edicion: datos.documento_edicion,
      creado_en: ahora,
      actualizado_en: ahora
    };
    await archivosDB.archivos.add(copia);
    return copia;
  });
}

/** Cambia el nombre o la carpeta. Mantiene el nombre único dentro de la carpeta de destino. */
export async function renombrarArchivo(uuid: string, nombre: string, carpeta: string): Promise<ArchivoLocal> {
  return archivosDB.transaction('rw', archivosDB.archivos, async () => {
    const fila = await archivosDB.archivos.get(uuid);
    if (!fila) throw new Error('El archivo ya no está en este equipo');
    const destino = normalizarCarpeta(carpeta);
    const limpio = nombre.trim() || fila.nombre;
    const final = nombreUnico(limpio, await nombresEnCarpeta(destino, uuid));
    await archivosDB.archivos.update(uuid, { nombre: final, carpeta: destino, actualizado_en: Date.now() });
    return { ...fila, nombre: final, carpeta: destino };
  });
}

export async function borrarArchivo(uuid: string): Promise<void> {
  await archivosDB.archivos.delete(uuid);
}

/** Borra todas las fotos de este usuario y cliente en el equipo. */
export async function borrarArchivosDe(p: Propietario): Promise<number> {
  return archivosDB.archivos.where('[usuario_id+cliente_id]').equals([p.usuario_id, p.cliente_id]).delete();
}

/** Fotos que todavía no forman parte de ningún PDF sincronizado (riesgo si se pierde el equipo). */
export async function contarSinPdf(p: Propietario): Promise<number> {
  const filas = await archivosDB.archivos.where('[usuario_id+cliente_id]').equals([p.usuario_id, p.cliente_id]).toArray();
  return filas.filter((f) => !f.en_pdf).length;
}

/**
 * Exporta al equipo: menú Compartir del sistema si el navegador acepta archivos (teléfonos);
 * si no, descarga con el nombre del archivo (escritorio).
 */
export async function exportarArchivo(a: ArchivoLocal): Promise<'compartido' | 'descargado' | 'cancelado'> {
  const archivo = new File([a.contenido], a.nombre, { type: a.tipo });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [archivo] }) && navigator.share) {
    try {
      await navigator.share({ files: [archivo], title: a.nombre });
      return 'compartido';
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelado';
    }
  }
  const url = URL.createObjectURL(archivo);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = a.nombre;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'descargado';
}
