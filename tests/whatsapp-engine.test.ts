import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PHOTOS,
  handleMessage,
  initialState,
  type AnswerValue,
  type EngineInput,
  type EnginePorts,
  type ReportRef,
  type SessionState,
  type UserContext,
} from '../server/whatsapp/engine.ts';
import { applyAnswerToPayload, summarizePayload } from '../server/whatsapp/store.ts';

const user: UserContext = { userId: 'U1', nombre: 'Ana', clienteIds: ['C1'], canWrite: true };

function fakePorts(overrides: Partial<EnginePorts> = {}) {
  const answers: AnswerValue[] = [];
  let inner: any = { checklist: {}, circuits: [], observaciones: '', galeria: [] };
  let closed = false;
  let created = 0;
  const report: ReportRef = { uuid: 'R1', folio: 'INF-BOR-ABC123', assetTag: 'AC-01' };
  const ports: EnginePorts = {
    async findOrder(folio) {
      if (folio === 'OS-1') return { ok: true, order: { uuid: 'O1', folio: 'OS-1', clienteId: 'C1', sucursalId: 'S1' } };
      if (folio === 'OS-CERRADA') return { ok: false, reason: 'closed' };
      return { ok: false, reason: 'not_found' };
    },
    async findAsset(_order, tag) {
      return tag.toUpperCase() === 'AC-01' ? { tag: 'AC-01', nombre: 'Split sala 1', marca: 'Daikin' } : null;
    },
    async findResumableReport() { return null; },
    async createReport() { created++; return report; },
    async saveAnswer(_r, value, meta) {
      answers.push(value);
      inner = applyAnswerToPayload(inner, value, meta, '2026-12-15T00:00:00.000Z');
      return 'ok';
    },
    async addPhoto(_r, photo) {
      if (inner.galeria.length >= MAX_PHOTOS) return null;
      inner.galeria = [...inner.galeria, { src: photo.dataUrl, desc: photo.caption || '' }];
      return inner.galeria.length;
    },
    async closeReport() { closed = true; return 'ok'; },
    async getSummary(r) { return summarizePayload({ data: inner }, r); },
    ...overrides,
  };
  return { ports, answers, get inner() { return inner; }, get closed() { return closed; }, get created() { return created; } };
}

async function run(ports: EnginePorts, inputs: EngineInput[], start: SessionState = initialState()) {
  let state = start;
  const transcript: string[] = [];
  for (const input of inputs) {
    const result = await handleMessage(state, input, user, ports);
    state = result.state;
    transcript.push(...result.replies.map(r => r.text));
  }
  return { state, transcript };
}

const t = (text: string): EngineInput => ({ kind: 'text', text });
const image = (n: number): EngineInput => ({ kind: 'image', load: async () => ({ dataUrl: `data:image/jpeg;base64,${n}`, caption: `foto ${n}` }) });

test('flujo feliz completo: OS, TAG, 5 preguntas, resumen y cierre', async () => {
  const fake = fakePorts();
  const { state, transcript } = await run(fake.ports, [
    t('OS-1'),
    t('ac-01'),
    { kind: 'button', id: 'q1_obs', title: 'Observaciones' },
    t('Filtro sucio'),
    t('baja 118 alta 310'),
    t('12,4 12,1 12,6'),
    t('Se recomienda cambio de filtros'),
    image(1),
    image(2),
    t('LISTO'),
    t('CERRAR'),
  ]);
  assert.equal(state.step, 'IDLE');
  assert.equal(fake.closed, true);
  assert.equal(fake.created, 1);
  assert.deepEqual(fake.inner.checklist['0'], { status: 'obs', findings: 'Filtro sucio', photos: [] });
  assert.equal(fake.inner.circuits[0].pb, '118');
  assert.equal(fake.inner.circuits[0].pa, '310');
  assert.deepEqual(
    { r: fake.inner.circuits[0].compressors[0].r, s: fake.inner.circuits[0].compressors[0].s, t: fake.inner.circuits[0].compressors[0].t },
    { r: '12.4', s: '12.1', t: '12.6' },
  );
  assert.equal(fake.inner.observaciones, 'Se recomienda cambio de filtros');
  assert.equal(fake.inner.galeria.length, 2);
  assert.ok(transcript.some(line => line.includes('Resumen INF-BOR-ABC123')));
  assert.ok(transcript.some(line => line.includes('cerrada en el chat')));
});

test('folio inexistente y OS cerrada no avanzan', async () => {
  const fake = fakePorts();
  let result = await run(fake.ports, [t('OS-999')]);
  assert.equal(result.state.step, 'IDLE');
  assert.match(result.transcript.join('\n'), /No encontré la OS/);
  result = await run(fake.ports, [t('OS-CERRADA')]);
  assert.equal(result.state.step, 'IDLE');
  assert.match(result.transcript.join('\n'), /está cerrada/);
});

test('TAG de otra sucursal se rechaza sin crear informe', async () => {
  const fake = fakePorts();
  const { state, transcript } = await run(fake.ports, [t('OS-1'), t('XX-99')]);
  assert.equal(state.step, 'ESPERA_TAG');
  assert.equal(fake.created, 0);
  assert.match(transcript.at(-1)!, /no existe en la sucursal/);
});

test('respuesta inválida repregunta y no guarda', async () => {
  const fake = fakePorts();
  const { state } = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('mucha presión')]);
  assert.equal(state.step, 'PREGUNTA');
  assert.equal(state.question, 2);
  assert.equal(fake.answers.length, 1);
});

test('presiones invertidas se rechazan', async () => {
  const fake = fakePorts();
  const { state, transcript } = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('310 118')]);
  assert.equal(state.question, 2);
  assert.match(transcript.at(-1)!, /baja debe ser menor/);
});

test('voz: pide confirmación; NO repregunta, SI guarda', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok')]);
  let result = await run(fake.ports, [{ kind: 'audio', transcript: 'la baja está en 118 y la alta en 310' }], base.state);
  assert.equal(result.state.step, 'CONFIRMA_VOZ');
  assert.equal(fake.answers.length, 1);
  result = await run(fake.ports, [{ kind: 'button', id: 'confirm_no', title: 'No' }], result.state);
  assert.equal(result.state.step, 'PREGUNTA');
  assert.equal(fake.answers.length, 1);
  result = await run(fake.ports, [{ kind: 'audio', transcript: 'baja 120 alta 300' }, { kind: 'button', id: 'confirm_si', title: 'Sí' }], result.state);
  assert.equal(result.state.question, 3);
  assert.equal(fake.inner.circuits[0].pb, '120');
  assert.equal(fake.inner.whatsapp.respuestas.at(-1).fuente, 'voz');
  assert.equal(fake.inner.whatsapp.respuestas.at(-1).transcripcion, 'baja 120 alta 300');
});

test('audio sin transcripción pide escribir', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01')]);
  const result = await run(fake.ports, [{ kind: 'audio', transcript: null }], base.state);
  assert.equal(result.state.question, 1);
  assert.match(result.transcript[0], /No pude transcribir/);
});

test('extracción por IA se valida y siempre se confirma', async () => {
  const fake = fakePorts({ extractWithAI: async () => 'baja 115 alta 305' });
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok')]);
  const result = await run(fake.ports, [t('ciento quince y trescientos cinco')], base.state);
  assert.equal(result.state.step, 'CONFIRMA_VOZ');
  assert.equal(fake.answers.length, 1);
});

test('extracción por IA inválida no se acepta', async () => {
  const fake = fakePorts({ extractWithAI: async () => 'baja 900 alta 1000' });
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok')]);
  const result = await run(fake.ports, [t('no sé')], base.state);
  assert.equal(result.state.step, 'PREGUNTA');
  assert.equal(result.state.question, 2);
});

test('EDITAR n desde el resumen vuelve al resumen', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('118 310'), t('12'), t('sin observaciones'), t('listo')]);
  assert.equal(base.state.step, 'RESUMEN');
  assert.equal(fake.inner.circuits[0].compressors[0].s, '');
  const result = await run(fake.ports, [t('editar 2'), t('baja 100 alta 290')], base.state);
  assert.equal(result.state.step, 'RESUMEN');
  assert.equal(fake.inner.circuits[0].pb, '100');
});

test('EDITAR fuera de rango se rechaza', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('118 310'), t('12'), t('sin observaciones'), t('listo')]);
  const result = await run(fake.ports, [t('editar 9')], base.state);
  assert.equal(result.state.step, 'RESUMEN');
});

test('máximo de fotos', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('118 310'), t('12'), t('sin observaciones')]);
  const inputs = Array.from({ length: MAX_PHOTOS + 1 }, (_, i) => image(i));
  const result = await run(fake.ports, inputs, base.state);
  assert.equal(fake.inner.galeria.length, MAX_PHOTOS);
  assert.match(result.transcript.at(-1)!, /No pude agregar la foto/);
});

test('foto con error de descarga informa sin romper el flujo', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('118 310'), t('12'), t('sin observaciones')]);
  const result = await run(fake.ports, [{ kind: 'image', load: async () => ({ error: 'muy pesada' }) }], base.state);
  assert.equal(result.transcript[0], 'muy pesada');
  assert.equal(result.state.question, 5);
});

test('fotos fuera de la pregunta 5 se rechazan', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01')]);
  const result = await run(fake.ports, [image(1)], base.state);
  assert.equal(fake.inner.galeria.length, 0);
  assert.match(result.transcript[0], /pregunta 5/);
});

test('CANCELAR deja el informe en borrador y vuelve a IDLE', async () => {
  const fake = fakePorts();
  const { state, transcript } = await run(fake.ports, [t('OS-1'), t('AC-01'), t('cancelar')]);
  assert.equal(state.step, 'IDLE');
  assert.match(transcript.at(-1)!, /queda en borrador/);
});

test('reanudar informe borrador existente', async () => {
  const fake = fakePorts({ findResumableReport: async () => ({ uuid: 'R1', folio: 'INF-BOR-ABC123', assetTag: 'AC-01' }) });
  const { state, transcript } = await run(fake.ports, [t('OS-1'), t('AC-01')]);
  assert.equal(state.step, 'RESUMEN');
  assert.equal(fake.created, 0);
  assert.match(transcript.join('\n'), /Retomando/);
});

test('usuario sin permiso de escritura', async () => {
  const fake = fakePorts();
  const result = await handleMessage(initialState(), t('OS-1'), { ...user, canWrite: false }, fake.ports);
  assert.equal(result.state.step, 'IDLE');
  assert.match(result.replies[0].text, /no tiene permiso/);
});

test('informe no editable al guardar respuesta', async () => {
  const fake = fakePorts({ saveAnswer: async () => 'not_editable' });
  const { state, transcript } = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok')]);
  assert.equal(state.step, 'IDLE');
  assert.match(transcript.at(-1)!, /ya no es editable/);
});

test('falla con detalle en un solo mensaje', async () => {
  const fake = fakePorts();
  await run(fake.ports, [t('OS-1'), t('AC-01'), t('falla: compresor con ruido')]);
  assert.deepEqual(fake.inner.checklist['0'], { status: 'falla', findings: 'compresor con ruido', photos: [] });
});

test('ESTADO y AYUDA no cambian el estado', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01')]);
  const result = await run(fake.ports, [t('estado'), t('ayuda')], base.state);
  assert.deepEqual(result.state, base.state);
});

test('applyAnswerToPayload conserva fotos del checklist y limita la bitácora', () => {
  let inner: any = { checklist: { 0: { status: 'ok', findings: '', photos: ['data:x'] } } };
  for (let i = 0; i < 60; i++) {
    inner = applyAnswerToPayload(inner, { question: 1, status: 'falla', findings: `f${i}` }, { source: 'texto' }, 'x');
  }
  assert.deepEqual(inner.checklist['0'].photos, ['data:x']);
  assert.equal(Object.keys(inner.checklist).length, 1);
  assert.equal(inner.whatsapp.respuestas.length, 50);
});

test('voz: un audio "sí, correcto" confirma y no se guarda como observación', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), t('ok'), t('118 310'), t('12')]);
  let result = await run(fake.ports, [{ kind: 'audio', transcript: 'compresor con leve vibración' }], base.state);
  assert.equal(result.state.step, 'CONFIRMA_VOZ');
  result = await run(fake.ports, [{ kind: 'audio', transcript: 'Sí, correcto' }], result.state);
  assert.equal(fake.inner.observaciones, 'compresor con leve vibración');
  assert.equal(result.state.question, 5);
});

test('pregunta 1: con detalle pendiente, un nuevo estado lo reemplaza', async () => {
  const fake = fakePorts();
  const base = await run(fake.ports, [t('OS-1'), t('AC-01'), { kind: 'button', id: 'q1_falla', title: 'Falla' }]);
  assert.equal(base.state.partialStatus, 'falla');
  const result = await run(fake.ports, [{ kind: 'button', id: 'q1_ok', title: 'OK' }], base.state);
  assert.deepEqual(fake.inner.checklist['0'], { status: 'ok', findings: '', photos: [] });
  assert.equal(result.state.question, 2);
});

test('IDLE: un saludo muestra la ayuda en vez de buscar una OS', async () => {
  let searched = false;
  const fake = fakePorts({ findOrder: async () => { searched = true; return { ok: false, reason: 'not_found' }; } });
  const result = await run(fake.ports, [t('hola')]);
  assert.equal(searched, false);
  assert.match(result.transcript[0], /Inspección por WhatsApp/);
});
