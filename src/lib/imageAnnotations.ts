// Lógica pura (sin DOM) del editor de imágenes con cotas. Ver docs/WHATSAPP_INSPECCION_DISENO.md §10.

export type ScaleUnit = 'mm' | 'cm' | 'm';

export interface AnnotationScale {
  unitsPerPx: number;
  unit: ScaleUnit;
}

export type AnnotationShape =
  | { id: string; type: 'dimension'; x1: number; y1: number; x2: number; y2: number; color: string; stroke: number; label?: string }
  | { id: string; type: 'arrow' | 'rect' | 'ellipse'; x1: number; y1: number; x2: number; y2: number; color: string; stroke: number }
  | { id: string; type: 'text'; x1: number; y1: number; text: string; color: string; stroke: number };

export interface ImageAnnotations {
  version: 1;
  width: number;
  height: number;
  scale?: AnnotationScale;
  shapes: AnnotationShape[];
}

export interface Point { x: number; y: number }
export interface Rect { left: number; top: number; width: number; height: number }

const UNITS: ScaleUnit[] = ['mm', 'cm', 'm'];
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function distancePx(shape: { x1: number; y1: number; x2: number; y2: number }): number {
  return Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1);
}

export function computeScale(pxLength: number, realLength: number, unit: ScaleUnit): AnnotationScale {
  if (!isNum(pxLength) || !isNum(realLength) || pxLength <= 0 || realLength <= 0) {
    throw new Error('Longitud inválida para calibrar');
  }
  if (!UNITS.includes(unit)) throw new Error('Unidad inválida');
  return { unitsPerPx: realLength / pxLength, unit };
}

export function formatDimension(shape: AnnotationShape, scale?: AnnotationScale): string {
  if (shape.type !== 'dimension') return '';
  if (!scale) return shape.label?.trim() ?? '';
  const value = distancePx(shape) * scale.unitsPerPx;
  const digits = scale.unit === 'mm' ? 0 : scale.unit === 'cm' ? 1 : 2;
  return `≈ ${value.toFixed(digits)} ${scale.unit}`;
}

/** Rectángulo (en px de pantalla) que ocupa la imagen dentro de un contenedor con object-fit: contain. */
/**
 * Interpreta el largo real ingresado al calibrar. Acepta coma o punto decimal
 * ("60", "1,25", "0.8"). Rechaza un separador seguido de exactamente 3 dígitos
 * ("1.200", "1,200"), que puede ser separador de miles: una escala 1000 veces
 * errónea afectaría todas las cotas.
 */
export function parseRealLength(input: string): { ok: true; value: number } | { ok: false; error: string } {
  const raw = String(input || '').trim().replace(/\s+/g, '');
  if (!/^\d+(?:[.,]\d+)?$/.test(raw)) {
    return { ok: false, error: 'Ingrese un número, por ejemplo 60 o 1,25 (sin separador de miles).' };
  }
  if (/^\d{1,3}[.,]\d{3}$/.test(raw)) {
    return { ok: false, error: `"${raw}" es ambiguo: escriba ${raw.replace(/[.,]/, '')} (sin separador de miles) o use otra unidad.` };
  }
  const value = Number(raw.replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return { ok: false, error: 'Ingrese un largo real mayor que cero.' };
  return { ok: true, value };
}

export function containRect(rect: Rect, imgW: number, imgH: number) {
  const k = Math.min(rect.width / imgW, rect.height / imgH);
  const w = imgW * k;
  const h = imgH * k;
  return { k, offX: (rect.width - w) / 2, offY: (rect.height - h) / 2, w, h };
}

/** pt en coordenadas de pantalla (relativas al rect del canvas) -> píxeles de la imagen original. */
export function screenToImage(pt: Point, rect: Rect, imgW: number, imgH: number): Point {
  const { k, offX, offY } = containRect(rect, imgW, imgH);
  return { x: (pt.x - rect.left - offX) / k, y: (pt.y - rect.top - offY) / k };
}

export function imageToScreen(pt: Point, rect: Rect, imgW: number, imgH: number): Point {
  const { k, offX, offY } = containRect(rect, imgW, imgH);
  return { x: rect.left + offX + pt.x * k, y: rect.top + offY + pt.y * k };
}

let idCounter = 0;
export function createShapeId(): string {
  idCounter += 1;
  return `s_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function serializeAnnotations(a: ImageAnnotations): string {
  return JSON.stringify(a);
}

function parseShape(raw: any): AnnotationShape | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || typeof raw.color !== 'string' || !isNum(raw.stroke) || raw.stroke <= 0) return null;
  const base = { id: raw.id, color: raw.color, stroke: raw.stroke };
  switch (raw.type) {
    case 'dimension':
    case 'arrow':
    case 'rect':
    case 'ellipse': {
      if (![raw.x1, raw.y1, raw.x2, raw.y2].every(isNum)) return null;
      const coords = { x1: raw.x1, y1: raw.y1, x2: raw.x2, y2: raw.y2 };
      if (raw.type === 'dimension') {
        const s: AnnotationShape = { ...base, type: 'dimension', ...coords };
        if (typeof raw.label === 'string') s.label = raw.label;
        return s;
      }
      return { ...base, type: raw.type, ...coords };
    }
    case 'text':
      if (!isNum(raw.x1) || !isNum(raw.y1) || typeof raw.text !== 'string') return null;
      return { ...base, type: 'text', x1: raw.x1, y1: raw.y1, text: raw.text };
    default:
      return null;
  }
}

/** Acepta string JSON u objeto. Devuelve null si es inválido o version != 1. */
export function parseAnnotations(input: unknown): ImageAnnotations | null {
  let raw: any = input;
  if (typeof input === 'string') {
    try { raw = JSON.parse(input); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return null;
  if (!isNum(raw.width) || !isNum(raw.height) || raw.width <= 0 || raw.height <= 0) return null;
  const out: ImageAnnotations = {
    version: 1,
    width: raw.width,
    height: raw.height,
    shapes: Array.isArray(raw.shapes)
      ? raw.shapes.map(parseShape).filter((s: AnnotationShape | null): s is AnnotationShape => s !== null)
      : []
  };
  const sc = raw.scale;
  if (sc && typeof sc === 'object' && isNum(sc.unitsPerPx) && sc.unitsPerPx > 0 && UNITS.includes(sc.unit)) {
    out.scale = { unitsPerPx: sc.unitsPerPx, unit: sc.unit };
  }
  return out;
}
