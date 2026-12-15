import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  extractMessages,
  isAllowedMediaUrl,
  sniffMime,
  toGraphMessage,
  verifyChallenge,
  verifySignature,
  downloadMedia,
  MediaError,
} from '../server/whatsapp/meta.ts';
import {
  parseCommand,
  parseCurrents,
  parseOrderFolio,
  parsePressures,
  parseVisualStatus,
  extractNumbers,
} from '../server/whatsapp/parser.ts';
import { processWebhook } from '../server/whatsapp/webhook.ts';

const sign = (body: Buffer, secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

test('firma HMAC: válida, inválida, ausente y con otro secreto', () => {
  const body = Buffer.from('{"a":1}');
  assert.equal(verifySignature(body, sign(body, 's3cr3t'), 's3cr3t'), true);
  assert.equal(verifySignature(body, sign(body, 'otro'), 's3cr3t'), false);
  assert.equal(verifySignature(body, undefined, 's3cr3t'), false);
  assert.equal(verifySignature(body, 'sha256=abc', 's3cr3t'), false);
  assert.equal(verifySignature(body, sign(body, ''), ''), false);
  assert.equal(verifySignature(Buffer.from('{"a":2}'), sign(body, 's3cr3t'), 's3cr3t'), false);
});

test('verificación del webhook (hub.challenge)', () => {
  const query = { 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '12345' };
  assert.equal(verifyChallenge(query, 'tok'), '12345');
  assert.equal(verifyChallenge({ ...query, 'hub.verify_token': 'x' }, 'tok'), null);
  assert.equal(verifyChallenge(query, ''), null);
  assert.equal(verifyChallenge({ ...query, 'hub.challenge': '<script>' }, 'tok'), null);
});

test('processWebhook rechaza sin secreto (503) y con firma inválida (401) antes de tocar la base', async () => {
  const body = Buffer.from('{}');
  const sql: any = () => { throw new Error('no debe consultar la base'); };
  const previous = process.env.WHATSAPP_APP_SECRET;
  delete process.env.WHATSAPP_APP_SECRET;
  assert.equal((await processWebhook(body, sign(body, 'x'), { sql })).status, 503);
  process.env.WHATSAPP_APP_SECRET = 'x';
  assert.equal((await processWebhook(body, sign(body, 'y'), { sql })).status, 401);
  assert.equal((await processWebhook(body, sign(body, 'x'), { sql })).status, 200);
  if (previous === undefined) delete process.env.WHATSAPP_APP_SECRET; else process.env.WHATSAPP_APP_SECRET = previous;
});

test('extractMessages normaliza tipos, descarta inválidos y ordena por timestamp', () => {
  const payload = {
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          contacts: [{ wa_id: '56911112222', profile: { name: 'Ana' } }],
          statuses: [{ id: 'ignored' }],
          messages: [
            { id: 'm2', from: '56911112222', timestamp: '20', type: 'image', image: { id: '123', mime_type: 'image/jpeg', caption: 'placa' } },
            { id: 'm1', from: '56911112222', timestamp: '10', type: 'text', text: { body: 'OS-1' } },
            { id: 'm3', from: '56911112222', timestamp: '30', type: 'interactive', interactive: { button_reply: { id: 'q1_ok', title: 'OK' } } },
            { id: 'm4', from: '56911112222', timestamp: '40', type: 'audio', audio: { id: '../etc' } },
            { id: 'm5', from: 'abc', timestamp: '50', type: 'text', text: { body: 'x' } },
            { id: 'm6', from: '56911112222', timestamp: '60', type: 'sticker', sticker: {} },
          ],
        },
      }],
    }],
  };
  const messages = extractMessages(payload);
  assert.deepEqual(messages.map(m => m.id), ['m1', 'm2', 'm3', 'm6']);
  assert.equal(messages[0].type, 'text');
  assert.equal(messages[0].contactName, 'Ana');
  assert.equal(messages[1].type === 'image' && messages[1].caption, 'placa');
  assert.equal(messages[2].type === 'button' && messages[2].buttonId, 'q1_ok');
  assert.equal(messages[3].type, 'unsupported');
  assert.deepEqual(extractMessages(null), []);
});

test('lista blanca de URLs de media (anti-SSRF)', () => {
  assert.equal(isAllowedMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1'), true);
  assert.equal(isAllowedMediaUrl('https://scontent.xx.fbcdn.net/v/abc'), true);
  assert.equal(isAllowedMediaUrl('http://lookaside.fbsbx.com/x'), false);
  assert.equal(isAllowedMediaUrl('https://fbsbx.com.evil.com/x'), false);
  assert.equal(isAllowedMediaUrl('https://evilfbsbx.com/x'), false);
  assert.equal(isAllowedMediaUrl('https://lookaside.fbsbx.com:8443/x'), false);
  assert.equal(isAllowedMediaUrl('https://user:pass@lookaside.fbsbx.com/x'), false);
  assert.equal(isAllowedMediaUrl('https://169.254.169.254/latest'), false);
  assert.equal(isAllowedMediaUrl('no es url'), false);
});

test('detección de tipo real por bytes', () => {
  assert.equal(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'image'), 'image/jpeg');
  assert.equal(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image'), 'image/png');
  assert.equal(sniffMime(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), 'image'), null);
  assert.equal(sniffMime(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), 'audio'), 'audio/ogg');
  assert.equal(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'audio'), null);
});

test('downloadMedia: rechaza URL no permitida, tamaño excesivo y tipo falso', async () => {
  process.env.WHATSAPP_ACCESS_TOKEN = 'token';
  const fakeFetch = (meta: any, body: Uint8Array) => (async (url: string) => {
    if (url.startsWith('https://graph.facebook.com/')) return new Response(JSON.stringify(meta), { status: 200 });
    return new Response(body, { status: 200 });
  }) as any;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const ok = await downloadMedia('123', 'image', 1000, fakeFetch({ url: 'https://lookaside.fbsbx.com/x' }, jpeg));
  assert.equal(ok.mime, 'image/jpeg');
  await assert.rejects(downloadMedia('123', 'image', 1000, fakeFetch({ url: 'https://evil.example/x' }, jpeg)), (e: any) => e instanceof MediaError && e.code === 'download_failed');
  await assert.rejects(downloadMedia('123', 'image', 3, fakeFetch({ url: 'https://lookaside.fbsbx.com/x' }, jpeg)), (e: any) => e.code === 'too_large');
  await assert.rejects(downloadMedia('123', 'image', 1000, fakeFetch({ url: 'https://lookaside.fbsbx.com/x', file_size: 5000 }, jpeg)), (e: any) => e.code === 'too_large');
  await assert.rejects(downloadMedia('123', 'image', 1000, fakeFetch({ url: 'https://lookaside.fbsbx.com/x' }, new Uint8Array([1, 2, 3, 4]))), (e: any) => e.code === 'bad_type');
  await assert.rejects(downloadMedia('12/../a', 'image', 1000, fakeFetch({}, jpeg)), (e: any) => e.code === 'download_failed');
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  await assert.rejects(downloadMedia('123', 'image', 1000, fakeFetch({}, jpeg)), (e: any) => e.code === 'not_configured');
});

test('toGraphMessage recorta títulos de botones a 20 y máximo 3', () => {
  const message: any = toGraphMessage('569', { type: 'buttons', text: 'x', buttons: [1, 2, 3, 4].map(i => ({ id: `b${i}`, title: 'Un título demasiado largo' })) });
  assert.equal(message.interactive.action.buttons.length, 3);
  assert.equal(message.interactive.action.buttons[0].reply.title.length, 20);
});

test('parser: comandos', () => {
  assert.deepEqual(parseCommand('  Cerrar! '), { type: 'cerrar' });
  assert.deepEqual(parseCommand('editar 3'), { type: 'editar', question: 3 });
  assert.deepEqual(parseCommand('Sí'), { type: 'si' });
  assert.equal(parseCommand('cerrar la puerta'), null);
});

test('parser: folio de OS', () => {
  assert.equal(parseOrderFolio('OS-1700000000'), 'OS-1700000000');
  assert.equal(parseOrderFolio('iniciar os 12'), 'OS-12');
  assert.equal(parseOrderFolio('hola, ¿cómo estás?'), null);
});

test('parser: estado visual', () => {
  assert.equal(parseVisualStatus('Todo bien'), 'ok');
  assert.equal(parseVisualStatus('observación'), 'obs');
  assert.equal(parseVisualStatus('FALLA'), 'falla');
  assert.equal(parseVisualStatus('quizás'), null);
});

test('parser: números, presiones y corrientes', () => {
  assert.deepEqual(extractNumbers('12,5 y 7.25'), [12.5, 7.25]);
  assert.deepEqual(parsePressures('alta 310 baja 118'), { ok: true, value: { pb: '118', pa: '310' } });
  assert.deepEqual(parsePressures('118 de baja y 310 de alta'), { ok: true, value: { pb: '118', pa: '310' } });
  assert.equal(parsePressures('118').ok, false);
  assert.equal(parsePressures('baja 118 alta 900').ok, false);
  assert.deepEqual(parseCurrents('L1 12,4 L2 12,1 L3 12,6'), { ok: true, value: { r: '12.4', s: '12.1', t: '12.6' } });
  assert.deepEqual(parseCurrents('8,5'), { ok: true, value: { r: '8.5', s: '', t: '' } });
  assert.equal(parseCurrents('12 13').ok, false);
  assert.equal(parseCurrents('L2 12').ok, false);
  assert.equal(parseCurrents('600 1 1').ok, false);
});

test('error transitorio de la base: el lote responde 503 para que Meta reintente', async () => {
  const previous = process.env.WHATSAPP_APP_SECRET;
  process.env.WHATSAPP_APP_SECRET = 'x';
  const body = Buffer.from(JSON.stringify({
    entry: [{ changes: [{ field: 'messages', value: { messages: [
      { id: 'm1', from: '56911112222', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'OS-1' } },
      { id: 'm2', from: '56911112222', timestamp: String(Math.floor(Date.now() / 1000) + 1), type: 'text', text: { body: 'AC-01' } },
    ] } }] }],
  }));
  let queries = 0;
  const sql: any = async () => { queries++; throw new Error('neon caído'); };
  const outcome = await processWebhook(body, sign(body, 'x'), { sql });
  assert.equal(outcome.status, 503);
  assert.equal(outcome.deferred, 1);
  assert.equal(outcome.processed, 0);
  assert.equal(queries, 1, 'corta el lote en el primer mensaje diferido para no desordenar la conversación');
  if (previous === undefined) delete process.env.WHATSAPP_APP_SECRET; else process.env.WHATSAPP_APP_SECRET = previous;
});

test('parser: confirmaciones cortas y folios sin dígitos', async () => {
  const { parseConfirmation } = await import('../server/whatsapp/parser.ts');
  assert.equal(parseConfirmation('Sí, correcto'), 'si');
  assert.equal(parseConfirmation('no, está mal'), 'no');
  assert.equal(parseConfirmation('la presión baja está en 118 y la alta en 310'), null);
  assert.equal(parseOrderFolio('hola'), null);
  assert.equal(parseOrderFolio('1700000000'), '1700000000');
});
