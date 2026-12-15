/**
 * Motor de conversación de inspección por WhatsApp.
 *
 * Es independiente del transporte (Meta) y de la base de datos: recibe el
 * estado de la sesión, una entrada normalizada y unos "puertos" (funciones
 * inyectadas) para leer/escribir datos. Devuelve el nuevo estado y las
 * respuestas a enviar. Así se prueba con dobles en memoria.
 */
import {
  parseAssetTag,
  parseCommand,
  parseCurrents,
  parseObservation,
  parseOrderFolio,
  parsePressures,
  parseConfirmation,
  parseVisualStatus,
  type ParseResult,
  type VisualStatus,
} from './parser.js';

export const QUESTION_COUNT = 5;
// Las fotos viajan como data-URL dentro del JSON del informe y el push de la app
// rechaza solicitudes > 1 MiB: se limita la cantidad y el peso (ver store.ts).
export const MAX_PHOTOS = 3;
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export type QuestionId = 1 | 2 | 3 | 4 | 5;
export type AnswerSource = 'texto' | 'voz' | 'boton' | 'ia';

export type AnswerValue =
  | { question: 1; status: VisualStatus; findings: string }
  | { question: 2; pb: string; pa: string }
  | { question: 3; r: string; s: string; t: string }
  | { question: 4; text: string };

export type SessionStep = 'IDLE' | 'ESPERA_TAG' | 'PREGUNTA' | 'CONFIRMA_VOZ' | 'RESUMEN';

export interface SessionState {
  step: SessionStep;
  order?: OrderRef;
  report?: ReportRef;
  question?: QuestionId;
  /** Pregunta 1: estado elegido, a la espera del detalle (OBS/FALLA). */
  partialStatus?: VisualStatus;
  /** Volver al resumen después de responder (flujo EDITAR n). */
  editing?: boolean;
  pending?: { value: AnswerValue; transcript: string };
}

export interface UserContext {
  userId: string;
  nombre: string;
  clienteIds: string[];
  canWrite: boolean;
  /** Administrador global: ve las OS de todos los clientes. */
  isAdmin?: boolean;
}

export interface OrderRef {
  uuid: string;
  folio: string;
  clienteId: string;
  sucursalId: string;
}

export interface AssetRef {
  tag: string;
  nombre: string;
  marca?: string;
  modelo?: string;
}

export interface ReportRef {
  uuid: string;
  folio: string;
  assetTag: string;
}

export interface ReportSummary {
  folio: string;
  assetTag: string;
  visual?: { status?: string; findings?: string };
  pressures?: { pb?: string; pa?: string };
  currents?: { r?: string; s?: string; t?: string };
  observaciones?: string;
  photoCount: number;
}

export type OrderLookup =
  | { ok: true; order: OrderRef }
  | { ok: false; reason: 'not_found' | 'closed' | 'forbidden' };

export interface EnginePorts {
  findOrder(folio: string, user: UserContext): Promise<OrderLookup>;
  findAsset(order: OrderRef, tag: string): Promise<AssetRef | null>;
  findResumableReport(order: OrderRef, tag: string, user: UserContext): Promise<ReportRef | null>;
  createReport(order: OrderRef, asset: AssetRef, user: UserContext): Promise<ReportRef>;
  saveAnswer(report: ReportRef, value: AnswerValue, meta: { source: AnswerSource; transcript?: string }): Promise<'ok' | 'not_editable'>;
  /** Agrega la foto de forma atómica. Devuelve el total, o null si no cabe (cantidad/peso) o no es editable. */
  addPhoto(report: ReportRef, photo: { dataUrl: string; caption?: string }): Promise<number | null>;
  closeReport(report: ReportRef): Promise<'ok' | 'not_editable'>;
  getSummary(report: ReportRef): Promise<ReportSummary>;
  /** Opcional: extracción por IA cuando el parser determinista no alcanza. */
  extractWithAI?(question: 1 | 2 | 3, text: string): Promise<string | null>;
}

export type EngineInput =
  | { kind: 'text'; text: string }
  | { kind: 'button'; id: string; title: string }
  | { kind: 'audio'; transcript: string | null }
  | { kind: 'image'; load: () => Promise<{ dataUrl: string; caption?: string } | { error: string }> }
  | { kind: 'unsupported' };

export type Reply =
  | { type: 'text'; text: string }
  | { type: 'buttons'; text: string; buttons: Array<{ id: string; title: string }> };

export interface EngineResult {
  state: SessionState;
  replies: Reply[];
}

export const initialState = (): SessionState => ({ step: 'IDLE' });

const text = (value: string): Reply => ({ type: 'text', text: value });

const QUESTION_TITLES: Record<QuestionId, string> = {
  1: 'Inspección visual general',
  2: 'Presiones circuito 1',
  3: 'Consumos compresor 1',
  4: 'Hallazgos y observaciones',
  5: 'Fotos de evidencia',
};

const STATUS_LABEL: Record<string, string> = { ok: 'OK', obs: 'Con observaciones', falla: 'Falla' };

const HELP_TEXT = [
  '*Inspección por WhatsApp*',
  '1. Escribe el folio de la Orden de Servicio (ej. *OS-1234*).',
  '2. Indica el TAG del equipo.',
  '3. Responde las 5 preguntas por texto, audio o fotos.',
  '4. Revisa el resumen y escribe *CERRAR*.',
  '',
  'Comandos: *AYUDA*, *ESTADO*, *CANCELAR*. En el resumen: *EDITAR 1..5* y *CERRAR*.',
  'La firma y la finalización formal del informe se hacen en la app.',
].join('\n');

export function questionPrompt(question: QuestionId): Reply {
  const header = `*Pregunta ${question}/${QUESTION_COUNT} · ${QUESTION_TITLES[question]}*`;
  switch (question) {
    case 1:
      return {
        type: 'buttons',
        text: `${header}\n¿Cuál es el resultado de la inspección visual del equipo?`,
        buttons: [
          { id: 'q1_ok', title: 'OK' },
          { id: 'q1_obs', title: 'Observaciones' },
          { id: 'q1_falla', title: 'Falla' },
        ],
      };
    case 2:
      return text(`${header}\nIndica presión *baja* y *alta* en psi.\nEjemplo: _baja 118 alta 310_`);
    case 3:
      return text(`${header}\nIndica la corriente en amperes: L1, L2 y L3 (o un solo valor si es monofásico).\nEjemplo: _12,4 12,1 12,6_`);
    case 4:
      return text(`${header}\nDescribe hallazgos y observaciones. Puedes dictarlo por audio.\nSi no hay, escribe _sin observaciones_.`);
    case 5:
      return text(`${header}\nEnvía hasta ${MAX_PHOTOS} fotos (con pie de foto si quieres). Cuando termines escribe *LISTO*.`);
  }
}

function describeValue(value: AnswerValue): string {
  switch (value.question) {
    case 1:
      return `Inspección visual: *${STATUS_LABEL[value.status]}*${value.findings ? ` — ${value.findings}` : ''}`;
    case 2:
      return `Presión baja *${value.pb} psi*, alta *${value.pa} psi*`;
    case 3:
      return value.s || value.t
        ? `L1 *${value.r} A*, L2 *${value.s || '—'} A*, L3 *${value.t || '—'} A*`
        : `Corriente *${value.r} A* (monofásico)`;
    case 4:
      return `Observaciones: "${value.text}"`;
  }
}

export function formatSummary(summary: ReportSummary): string {
  const visual = summary.visual?.status
    ? `${STATUS_LABEL[summary.visual.status] || summary.visual.status}${summary.visual.findings ? ` — ${summary.visual.findings}` : ''}`
    : '—';
  const pressures = summary.pressures?.pb || summary.pressures?.pa
    ? `baja ${summary.pressures?.pb || '—'} / alta ${summary.pressures?.pa || '—'} psi`
    : '—';
  const currents = summary.currents?.r
    ? [summary.currents.r, summary.currents.s, summary.currents.t].map(v => v || '—').join(' / ') + ' A'
    : '—';
  return [
    `*Resumen ${summary.folio}* · Equipo ${summary.assetTag}`,
    `1. Inspección visual: ${visual}`,
    `2. Presiones: ${pressures}`,
    `3. Consumos: ${currents}`,
    `4. Observaciones: ${summary.observaciones || '—'}`,
    `5. Fotos: ${summary.photoCount}`,
    '',
    'Escribe *EDITAR n* para corregir una respuesta o *CERRAR* para terminar.',
  ].join('\n');
}

const nextQuestion = (question: QuestionId): QuestionId | null =>
  question < QUESTION_COUNT ? ((question + 1) as QuestionId) : null;

function parseForQuestion(question: 1 | 2 | 3 | 4, raw: string, partialStatus?: VisualStatus): ParseResult<AnswerValue> {
  switch (question) {
    case 1: {
      if (partialStatus) {
        const newStatus = parseVisualStatus(raw);
        // Un nuevo estado (botón o palabra) reemplaza al anterior; no se guarda como hallazgo.
        if (newStatus) return { ok: true, value: { question: 1, status: newStatus, findings: '' } };
        const findings = parseObservation(raw);
        return 'error' in findings ? findings : { ok: true, value: { question: 1, status: partialStatus, findings: findings.value } };
      }
      // Permite "falla: compresor con ruido" en un solo mensaje.
      const [head, ...rest] = raw.split(/[:\-–,]/);
      const status = parseVisualStatus(head) || parseVisualStatus(raw);
      if (!status) return { ok: false, error: 'Responde *OK*, *Observaciones* o *Falla*.' };
      const detail = rest.join(' ').trim();
      if (status !== 'ok' && detail.length < 3) {
        return { ok: true, value: { question: 1, status, findings: '' } };
      }
      return { ok: true, value: { question: 1, status, findings: detail } };
    }
    case 2: {
      const result = parsePressures(raw);
      return 'error' in result ? result : { ok: true, value: { question: 2, ...result.value } };
    }
    case 3: {
      const result = parseCurrents(raw);
      return 'error' in result ? result : { ok: true, value: { question: 3, ...result.value } };
    }
    case 4: {
      const result = parseObservation(raw);
      return 'error' in result ? result : { ok: true, value: { question: 4, text: result.value } };
    }
  }
}

export async function handleMessage(
  stateIn: SessionState,
  input: EngineInput,
  user: UserContext,
  ports: EnginePorts,
): Promise<EngineResult> {
  const state: SessionState = { ...stateIn };
  const replies: Reply[] = [];
  const done = (next: SessionState = state): EngineResult => ({ state: next, replies });

  if (!user.canWrite) {
    replies.push(text('Tu perfil no tiene permiso para registrar inspecciones. Contacta al administrador.'));
    return done(initialState());
  }

  const rawText = input.kind === 'text' ? input.text : input.kind === 'button' ? input.id : input.kind === 'audio' ? input.transcript || '' : '';
  const command = input.kind === 'text' || input.kind === 'button' ? parseCommand(input.kind === 'button' ? buttonCommand(input.id) : input.text) : null;

  // ---- Comandos globales ----
  if (command?.type === 'ayuda') {
    replies.push(text(HELP_TEXT));
    if (state.step === 'PREGUNTA' && state.question) replies.push(questionPrompt(state.question));
    return done();
  }
  if (command?.type === 'estado') {
    if (!state.report) {
      replies.push(text(state.order ? `OS ${state.order.folio}: falta indicar el TAG del equipo.` : 'No tienes una inspección en curso. Escribe el folio de la OS para comenzar.'));
      return done();
    }
    replies.push(text(formatSummary(await ports.getSummary(state.report))));
    return done();
  }
  if (command?.type === 'cancelar') {
    replies.push(text(state.report
      ? `Inspección pausada. El informe ${state.report.folio} queda en borrador; puedes retomarlo escribiendo el folio de la OS y el mismo TAG, o editarlo en la app.`
      : 'Operación cancelada. Escribe el folio de una OS para comenzar.'));
    return done(initialState());
  }

  if (input.kind === 'unsupported') {
    replies.push(text('Ese tipo de mensaje no se procesa. Envía texto, audio o fotos.'));
    return done();
  }

  if (input.kind === 'audio' && !input.transcript) {
    replies.push(text('No pude transcribir el audio. Por favor escríbelo.'));
    return done();
  }

  switch (state.step) {
    case 'IDLE': {
      if (input.kind === 'image') {
        replies.push(text('Primero indica el folio de la OS para asociar las fotos.'));
        return done();
      }
      const folio = parseOrderFolio(rawText);
      if (!folio) {
        replies.push(text(`Hola ${user.nombre}. ${HELP_TEXT}`));
        return done();
      }
      const lookup = await ports.findOrder(folio, user);
      if ('reason' in lookup) {
        const reasons = {
          not_found: `No encontré la OS *${folio}*. Revisa el folio.`,
          closed: `La OS *${folio}* está cerrada y no admite nuevos informes.`,
          forbidden: `No tienes acceso a la OS *${folio}*.`,
        } as const;
        replies.push(text(reasons[lookup.reason]));
        return done();
      }
      replies.push(text(`OS *${lookup.order.folio}* encontrada. Indica el *TAG* del equipo a inspeccionar.`));
      return done({ step: 'ESPERA_TAG', order: lookup.order });
    }

    case 'ESPERA_TAG': {
      if (!state.order) return done(initialState());
      const tag = input.kind === 'image' ? null : parseAssetTag(rawText);
      if (!tag) {
        replies.push(text('Indica el TAG del equipo (ej. MATR.AC.001).'));
        return done();
      }
      const asset = await ports.findAsset(state.order, tag);
      if (!asset) {
        replies.push(text(`El TAG *${tag}* no existe en la sucursal de la OS ${state.order.folio}. Revísalo o regístralo en la app. Para cambiar de OS escribe *CANCELAR*.`));
        return done();
      }
      const resumable = await ports.findResumableReport(state.order, asset.tag, user);
      if (resumable) {
        replies.push(text(`Retomando el informe borrador *${resumable.folio}* de ${asset.tag}.`));
        replies.push(text(formatSummary(await ports.getSummary(resumable))));
        return done({ step: 'RESUMEN', order: state.order, report: resumable });
      }
      const report = await ports.createReport(state.order, asset, user);
      replies.push(text(`Equipo *${asset.tag}* — ${asset.nombre}${asset.marca ? ` (${asset.marca}${asset.modelo ? ` ${asset.modelo}` : ''})` : ''}.\nInforme *${report.folio}* creado en borrador.`));
      replies.push(questionPrompt(1));
      return done({ step: 'PREGUNTA', order: state.order, report, question: 1 });
    }

    case 'CONFIRMA_VOZ': {
      if (!state.report || !state.pending || !state.question) return done(initialState());
      // "sí", "sí, correcto", "no, está mal"… también por audio.
      const confirmation = command?.type === 'si' || command?.type === 'no'
        ? command.type
        : input.kind === 'text' || input.kind === 'audio' ? parseConfirmation(rawText) : null;
      if (confirmation === 'si') {
        return applyAnswer(state, state.pending.value, 'voz', state.pending.transcript, ports, replies);
      }
      if (confirmation === 'no') {
        replies.push(text('Entendido, vuelve a responder (texto o audio).'));
        replies.push(questionPrompt(state.question));
        return done({ ...state, step: 'PREGUNTA', pending: undefined, partialStatus: undefined });
      }
      // Otra respuesta se toma como una nueva respuesta a la misma pregunta, que
      // también requerirá confirmación si viene por voz.
      if (input.kind === 'button') {
        replies.push({ type: 'buttons', text: 'Responde *Sí* para guardar o *No* para repetir.', buttons: [{ id: 'confirm_si', title: 'Sí' }, { id: 'confirm_no', title: 'No' }] });
        return done();
      }
      return answerQuestion({ ...state, step: 'PREGUNTA', pending: undefined }, input, rawText, ports, replies);
    }

    case 'PREGUNTA':
      return answerQuestion(state, input, rawText, ports, replies, command);

    case 'RESUMEN': {
      if (!state.report) return done(initialState());
      if (command?.type === 'editar') {
        if (command.question < 1 || command.question > QUESTION_COUNT) {
          replies.push(text(`Indica un número de pregunta entre 1 y ${QUESTION_COUNT}.`));
          return done();
        }
        const question = command.question as QuestionId;
        replies.push(questionPrompt(question));
        return done({ ...state, step: 'PREGUNTA', question, editing: true, partialStatus: undefined, pending: undefined });
      }
      if (command?.type === 'cerrar') {
        const result = await ports.closeReport(state.report);
        if (result === 'not_editable') {
          replies.push(text(`El informe ${state.report.folio} ya no es editable desde WhatsApp (fue finalizado o la OS se cerró).`));
          return done(initialState());
        }
        replies.push(text([
          `✅ Inspección *${state.report.folio}* cerrada en el chat.`,
          'Queda en la app como borrador "Origen WhatsApp" pendiente de revisión, anotación de fotos y firma.',
          'Para otro equipo de la misma OS, escribe el folio de la OS nuevamente.',
        ].join('\n')));
        return done(initialState());
      }
      if (input.kind === 'image') {
        replies.push(text('Para agregar fotos escribe *EDITAR 5*.'));
        return done();
      }
      replies.push(text('Escribe *EDITAR n* para corregir una respuesta o *CERRAR* para terminar.'));
      return done();
    }
  }
}

function buttonCommand(id: string) {
  if (id === 'confirm_si') return 'si';
  if (id === 'confirm_no') return 'no';
  return id;
}

async function answerQuestion(
  state: SessionState,
  input: EngineInput,
  rawText: string,
  ports: EnginePorts,
  replies: Reply[],
  command: ReturnType<typeof parseCommand> = null,
): Promise<EngineResult> {
  const question = state.question;
  const report = state.report;
  if (!question || !report) return { state: initialState(), replies };

  // ---- Pregunta 5: fotos ----
  if (question === 5) {
    if (input.kind === 'image') {
      const loaded = await input.load();
      if ('error' in loaded) {
        replies.push(text(loaded.error));
        return { state, replies };
      }
      const count = await ports.addPhoto(report, loaded);
      if (count === null) {
        replies.push(text(`No pude agregar la foto: se alcanzó el máximo (${MAX_PHOTOS} fotos o el peso permitido). Escribe *LISTO* para continuar; puedes agregar más fotos en la app.`));
      } else {
        replies.push(text(`📷 Foto ${count}/${MAX_PHOTOS} guardada. Envía otra o escribe *LISTO*.`));
      }
      return { state, replies };
    }
    if (command?.type === 'listo' || command?.type === 'si') {
      return goToSummary(state, ports, replies);
    }
    replies.push(text('Envía fotos o escribe *LISTO* para continuar.'));
    return { state, replies };
  }

  if (input.kind === 'image') {
    replies.push(text(`Las fotos se reciben en la pregunta 5. Ahora responde: ${QUESTION_TITLES[question]}.`));
    return { state, replies };
  }

  // Botones de la pregunta 1.
  const source: AnswerSource = input.kind === 'audio' ? 'voz' : input.kind === 'button' ? 'boton' : 'texto';
  let parsed = parseForQuestion(question, rawText, state.partialStatus);
  let usedAI = false;
  if ('error' in parsed && question !== 4 && !state.partialStatus && ports.extractWithAI) {
    const candidate = await ports.extractWithAI(question, rawText).catch(() => null);
    if (candidate) {
      const retry = parseForQuestion(question, candidate);
      if ('value' in retry) {
        parsed = retry;
        usedAI = true;
      }
    }
  }
  if ('error' in parsed) {
    replies.push(text(parsed.error));
    return { state, replies };
  }

  // Pregunta 1 con OBS/FALLA sin detalle: pedir el detalle.
  if (parsed.value.question === 1 && parsed.value.status !== 'ok' && !parsed.value.findings) {
    replies.push(text(`Describe la ${parsed.value.status === 'falla' ? 'falla' : 'observación'} encontrada (texto o audio).`));
    return { state: { ...state, partialStatus: parsed.value.status }, replies };
  }

  if (source === 'voz' || usedAI) {
    replies.push({
      type: 'buttons',
      text: `Entendí:\n${describeValue(parsed.value)}\n${source === 'voz' ? `_(audio: "${truncate(rawText, 300)}")_\n` : ''}¿Es correcto?`,
      buttons: [
        { id: 'confirm_si', title: 'Sí' },
        { id: 'confirm_no', title: 'No' },
      ],
    });
    return { state: { ...state, step: 'CONFIRMA_VOZ', pending: { value: parsed.value, transcript: rawText } }, replies };
  }

  return applyAnswer(state, parsed.value, source, undefined, ports, replies);
}

async function applyAnswer(
  state: SessionState,
  value: AnswerValue,
  source: AnswerSource,
  transcript: string | undefined,
  ports: EnginePorts,
  replies: Reply[],
): Promise<EngineResult> {
  const report = state.report!;
  const saved = await ports.saveAnswer(report, value, { source, transcript });
  if (saved === 'not_editable') {
    replies.push(text(`El informe ${report.folio} ya no es editable desde WhatsApp (fue finalizado o la OS se cerró). Revísalo en la app.`));
    return { state: initialState(), replies };
  }
  replies.push(text(`✔️ ${describeValue(value)}`));
  const base: SessionState = { ...state, step: 'PREGUNTA', pending: undefined, partialStatus: undefined };
  if (state.editing) return goToSummary(base, ports, replies);
  const next = nextQuestion(value.question);
  if (!next) return goToSummary(base, ports, replies);
  replies.push(questionPrompt(next));
  return { state: { ...base, question: next }, replies };
}

async function goToSummary(state: SessionState, ports: EnginePorts, replies: Reply[]): Promise<EngineResult> {
  replies.push(text(formatSummary(await ports.getSummary(state.report!))));
  return {
    state: { step: 'RESUMEN', order: state.order, report: state.report },
    replies,
  };
}

function truncate(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
