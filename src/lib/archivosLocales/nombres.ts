/**
 * Nombres y carpetas que el editor propone para los archivos del equipo
 * (docs/PLAN_EDITOR_IMAGENES.md, sección 13.6). Funciones puras, sin acceso a datos.
 *
 * Nombre: <documento>_<revisión>_<referencia>_ed<n>.<ext>
 *   ITO-0001.003.CLI.12.26_R00_OBS-04_ed1.jpg
 * Carpeta: <cliente>/<obra o sucursal>/<documento>/<revisión>
 *   CLI/Obra 003/ITO 0001/R00
 */

/** Caracteres que no admiten Windows, macOS ni Android en nombres de archivo. */
const PROHIBIDOS = /[\\/:*?"<>|\u0000-\u001f]/g;

/** Parte de un nombre de archivo: sin espacios ni caracteres prohibidos. */
export function limpiarParteNombre(texto: string): string {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(PROHIBIDOS, '-')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}

/** Segmento de carpeta: admite espacios y tildes, pero no separadores ni caracteres prohibidos. */
export function limpiarSegmentoCarpeta(texto: string): string {
  return String(texto ?? '')
    .replace(PROHIBIDOS, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 60);
}

export interface DatosNombre {
  /** Número del documento: ITO, folio del informe, número de ticket. */
  documento: string;
  /** Revisión de la ITO (R00, R01…), si aplica. */
  revision?: string;
  /** Referencia dentro del documento: OBS-04, FOTO-03. */
  referencia?: string;
  /** Número de edición; 0 o ausente para el original. */
  edicion?: number;
  extension?: string;
}

export function nombreSugerido(d: DatosNombre): string {
  const partes = [d.documento, d.revision, d.referencia].map((p) => limpiarParteNombre(p || '')).filter(Boolean);
  if (partes.length === 0) partes.push('archivo');
  if (d.edicion && d.edicion > 0) partes.push(`ed${d.edicion}`);
  const ext = limpiarParteNombre(d.extension || 'jpg').replace(/^\.+/, '').toLowerCase() || 'jpg';
  return `${partes.join('_')}.${ext}`;
}

export interface DatosCarpeta {
  cliente?: string;
  /** Obra («Obra 003») o sucursal. */
  ubicacion?: string;
  documento?: string;
  revision?: string;
}

export function carpetaSugerida(d: DatosCarpeta): string {
  const segmentos = [d.cliente, d.ubicacion, d.documento, d.revision]
    .map((s) => limpiarSegmentoCarpeta(s || ''))
    .filter(Boolean);
  return segmentos.length ? segmentos.join('/') : 'Sin clasificar';
}

/** Normaliza una carpeta escrita por el usuario: segmentos limpios, sin vacíos ni «..». */
export function normalizarCarpeta(ruta: string): string {
  const segmentos = String(ruta ?? '')
    .split(/[\\/]+/)
    .map(limpiarSegmentoCarpeta)
    .filter((s) => s && s !== '.' && s !== '..');
  return segmentos.length ? segmentos.join('/') : 'Sin clasificar';
}

/** Si el nombre ya existe en la carpeta, agrega -2, -3… antes de la extensión. */
export function nombreUnico(nombre: string, existentes: Iterable<string>): string {
  const usados = new Set(Array.from(existentes, (n) => n.toLowerCase()));
  if (!usados.has(nombre.toLowerCase())) return nombre;
  const punto = nombre.lastIndexOf('.');
  const base = punto > 0 ? nombre.slice(0, punto) : nombre;
  const ext = punto > 0 ? nombre.slice(punto) : '';
  for (let i = 2; i < 10000; i++) {
    const candidato = `${base}-${i}${ext}`;
    if (!usados.has(candidato.toLowerCase())) return candidato;
  }
  return `${base}-${Date.now()}${ext}`;
}

/** Siguiente número de edición libre entre las copias de un mismo original. */
export function siguienteEdicion(edicionesExistentes: Array<number | undefined>): number {
  const max = edicionesExistentes.reduce<number>((m, n) => (typeof n === 'number' && n > m ? n : m), 0);
  return max + 1;
}

export interface NodoCarpeta {
  nombre: string;
  ruta: string;
  archivos: number;
  hijos: NodoCarpeta[];
}

/** Árbol de carpetas a partir de las rutas de los archivos, con el total de archivos de cada rama. */
export function arbolDeCarpetas(rutas: string[]): NodoCarpeta {
  const raiz: NodoCarpeta = { nombre: '', ruta: '', archivos: 0, hijos: [] };
  for (const ruta of rutas) {
    let nodo = raiz;
    nodo.archivos++;
    let acumulada = '';
    for (const segmento of normalizarCarpeta(ruta).split('/')) {
      acumulada = acumulada ? `${acumulada}/${segmento}` : segmento;
      let hijo = nodo.hijos.find((h) => h.nombre === segmento);
      if (!hijo) {
        hijo = { nombre: segmento, ruta: acumulada, archivos: 0, hijos: [] };
        nodo.hijos.push(hijo);
        nodo.hijos.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
      }
      hijo.archivos++;
      nodo = hijo;
    }
  }
  return raiz;
}

export function formatoTamano(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}
