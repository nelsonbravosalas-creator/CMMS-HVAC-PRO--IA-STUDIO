/**
 * Parser determinista de respuestas del inspector (texto o transcripción de voz).
 * No depende de IA: si no logra interpretar, devuelve un error legible y el
 * motor vuelve a preguntar (o, si está disponible, intenta la extracción por IA
 * y valida el resultado con estas mismas reglas).
 */

export type VisualStatus = 'ok' | 'obs' | 'falla';

export type Command =
  | { type: 'ayuda' }
  | { type: 'estado' }
  | { type: 'cancelar' }
  | { type: 'cerrar' }
  | { type: 'listo' }
  | { type: 'si' }
  | { type: 'no' }
  | { type: 'editar'; question: number };

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const PRESSURE_RANGE_PSI = { min: 0, max: 700 } as const;
export const CURRENT_RANGE_A = { min: 0, max: 500 } as const;
export const OBSERVATION_LENGTH = { min: 3, max: 2000 } as const;

export function normalizeText(text: string) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[¡¿]+|[¡!¿?.]+$/g, '')
    .trim();
}

const COMMAND_WORDS: Record<string, Command> = {
  ayuda: { type: 'ayuda' },
  help: { type: 'ayuda' },
  menu: { type: 'ayuda' },
  estado: { type: 'estado' },
  cancelar: { type: 'cancelar' },
  salir: { type: 'cancelar' },
  cerrar: { type: 'cerrar' },
  finalizar: { type: 'cerrar' },
  listo: { type: 'listo' },
  terminado: { type: 'listo' },
  si: { type: 'si' },
  s: { type: 'si' },
  correcto: { type: 'si' },
  confirmo: { type: 'si' },
  no: { type: 'no' },
  n: { type: 'no' },
  incorrecto: { type: 'no' },
};

/** Reconoce un comando solo si el mensaje completo es el comando (evita falsos positivos). */
export function parseCommand(text: string): Command | null {
  const normalized = normalizeText(text);
  if (!normalized) return null;
  const edit = normalized.match(/^(?:editar|corregir|cambiar)\s*(?:pregunta\s*)?(\d{1,2})$/);
  if (edit) return { type: 'editar', question: Number(edit[1]) };
  return COMMAND_WORDS[normalized] || null;
}

/** Extrae el folio de una OS: "OS-1700000000", "iniciar OS-12", "os 12". */
export function parseOrderFolio(text: string): string | null {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 80) return null;
  const withoutVerb = raw.replace(/^(?:iniciar|inicio|abrir|orden|os\s*n[°º]?)\s+/i, '').trim();
  const prefixed = withoutVerb.match(/\b(OS)[\s_-]*([A-Za-z0-9-]{1,60})\b/i);
  if (prefixed) return `OS-${prefixed[2]}`.toUpperCase();
  // Un folio sin prefijo debe contener al menos un dígito ("hola" no es un folio).
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(withoutVerb) && /\d/.test(withoutVerb)) return withoutVerb;
  return null;
}

/** Confirmación corta: "sí", "sí, correcto", "correcto", "no", "no, está mal". */
export function parseConfirmation(text: string): 'si' | 'no' | null {
  const normalized = normalizeText(text).replace(/[,;.!]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.split(' ').length > 4) return null;
  if (/^(si|s|correcto|confirmo|exacto|ok si|esta bien)\b/.test(normalized)) return 'si';
  if (/^(no|incorrecto|esta mal)\b/.test(normalized)) return 'no';
  return null;
}

/** TAG de equipo: alfanumérico con puntos, guiones o barras (ej. MATR.AC.001). */
export function parseAssetTag(text: string): string | null {
  const raw = String(text || '').trim().replace(/^tag[:\s]+/i, '').trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(raw)) return raw;
  return null;
}

export function parseVisualStatus(text: string): VisualStatus | null {
  const normalized = normalizeText(text);
  if (!normalized) return null;
  if (/^(q1_)?ok$|^(todo )?(bien|correcto|conforme|sin observacion(es)?|operativo|en orden)$/.test(normalized)) return 'ok';
  if (/^(q1_)?obs$|^observacion(es)?$|^con observacion(es)?$|^regular$/.test(normalized)) return 'obs';
  if (/^(q1_)?falla$|^(con )?falla(s)?$|^malo$|^mal$|^critico$|^no operativo$/.test(normalized)) return 'falla';
  return null;
}

/** Números con coma o punto decimal. "12,5" → 12.5. No interpreta números en palabras. */
export function extractNumbers(text: string): number[] {
  const matches = String(text || '').match(/-?\d+(?:[.,]\d+)?/g) || [];
  return matches.map(value => Number(value.replace(',', '.'))).filter(Number.isFinite);
}

const formatNumber = (value: number) => String(Math.round(value * 100) / 100);

function findLabeled(normalized: string, labels: string[]): number | null {
  for (const label of labels) {
    const match = normalized.match(new RegExp(`\\b${label}\\b\\s*(?:de|es|:|=)?\\s*(-?\\d+(?:[.,]\\d+)?)`));
    if (match) return Number(match[1].replace(',', '.'));
  }
  return null;
}

export function parsePressures(text: string): ParseResult<{ pb: string; pa: string }> {
  const normalized = normalizeText(text);
  let low = findLabeled(normalized, ['baja', 'succion', 'pb', 'low']);
  let high = findLabeled(normalized, ['alta', 'descarga', 'pa', 'high']);
  if (low === null || high === null) {
    const numbers = extractNumbers(normalized);
    if (numbers.length !== 2 || low !== null || high !== null) {
      return { ok: false, error: 'Necesito dos valores: presión baja y alta en psi. Ejemplo: "baja 118 alta 310".' };
    }
    [low, high] = numbers;
  }
  for (const value of [low, high]) {
    if (value < PRESSURE_RANGE_PSI.min || value > PRESSURE_RANGE_PSI.max) {
      return { ok: false, error: `Las presiones deben estar entre ${PRESSURE_RANGE_PSI.min} y ${PRESSURE_RANGE_PSI.max} psi.` };
    }
  }
  if (low >= high) {
    return { ok: false, error: 'La presión baja debe ser menor que la alta. Revisa el orden: primero baja, luego alta.' };
  }
  return { ok: true, value: { pb: formatNumber(low), pa: formatNumber(high) } };
}

export function parseCurrents(text: string): ParseResult<{ r: string; s: string; t: string }> {
  const normalized = normalizeText(text);
  const labeled = [
    findLabeled(normalized, ['l1', 'r', 'fase 1', 'fase uno']),
    findLabeled(normalized, ['l2', 's', 'fase 2', 'fase dos']),
    findLabeled(normalized, ['l3', 't', 'fase 3', 'fase tres']),
  ];
  let values: Array<number | null>;
  if (labeled.some(value => value !== null)) {
    if (labeled[0] === null) {
      return { ok: false, error: 'Falta el valor de L1. Ejemplo: "L1 12,4 L2 12,1 L3 12,6".' };
    }
    values = labeled;
  } else {
    // Ignora las marcas de fase sueltas ("1", "2", "3") que no traen valor.
    const numbers = extractNumbers(normalized);
    if (numbers.length !== 1 && numbers.length !== 3) {
      return { ok: false, error: 'Indica la corriente en amperes: un valor (monofásico) o tres (L1, L2, L3). Ejemplo: "12,4 12,1 12,6".' };
    }
    values = numbers.length === 1 ? [numbers[0], null, null] : numbers;
  }
  for (const value of values) {
    if (value !== null && (value < CURRENT_RANGE_A.min || value > CURRENT_RANGE_A.max)) {
      return { ok: false, error: `Las corrientes deben estar entre ${CURRENT_RANGE_A.min} y ${CURRENT_RANGE_A.max} A.` };
    }
  }
  const [r, s, t] = values.map(value => (value === null ? '' : formatNumber(value)));
  return { ok: true, value: { r, s, t } };
}

export function parseObservation(text: string): ParseResult<string> {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < OBSERVATION_LENGTH.min) {
    return { ok: false, error: 'La observación es muy corta. Describe lo encontrado o escribe "sin observaciones".' };
  }
  if (clean.length > OBSERVATION_LENGTH.max) {
    return { ok: false, error: `La observación supera ${OBSERVATION_LENGTH.max} caracteres. Resume o divídela en la app.` };
  }
  return { ok: true, value: clean };
}
