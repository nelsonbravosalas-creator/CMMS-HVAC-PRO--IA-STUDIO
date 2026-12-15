import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeScale, createShapeId, distancePx, formatDimension, imageToScreen,
  parseAnnotations, screenToImage, serializeAnnotations, type AnnotationShape, type ImageAnnotations
} from '../src/lib/imageAnnotations';

const dim = (x2: number, label?: string): AnnotationShape =>
  ({ id: 'a', type: 'dimension', x1: 0, y1: 0, x2, y2: 0, color: '#f00', stroke: 3, label });

test('distancePx calcula la hipotenusa', () => {
  assert.equal(distancePx({ x1: 0, y1: 0, x2: 3, y2: 4 }), 5);
});

test('computeScale calcula unidades por píxel y valida entradas', () => {
  assert.deepEqual(computeScale(200, 100, 'cm'), { unitsPerPx: 0.5, unit: 'cm' });
  assert.throws(() => computeScale(0, 10, 'mm'));
  assert.throws(() => computeScale(10, 0, 'mm'));
  assert.throws(() => computeScale(10, -1, 'mm'));
  assert.throws(() => computeScale(NaN, 1, 'mm'));
  assert.throws(() => computeScale(1, Infinity, 'm'));
});

test('formatDimension con escala usa ≈ y decimales por unidad', () => {
  assert.equal(formatDimension(dim(100), { unitsPerPx: 1.234, unit: 'mm' }), '≈ 123 mm');
  assert.equal(formatDimension(dim(100), { unitsPerPx: 0.1234, unit: 'cm' }), '≈ 12.3 cm');
  assert.equal(formatDimension(dim(100), { unitsPerPx: 0.01234, unit: 'm' }), '≈ 1.23 m');
});

test('formatDimension sin escala usa el label del usuario o vacío', () => {
  assert.equal(formatDimension(dim(100, ' 2 m ')), '2 m');
  assert.equal(formatDimension(dim(100)), '');
});

test('conversión pantalla <-> imagen con letterbox', () => {
  // imagen 1000x500 en contenedor 500x500 => k=0.5, imagen 500x250, offY=125
  const rect = { left: 10, top: 20, width: 500, height: 500 };
  const p = screenToImage({ x: 10 + 250, y: 20 + 250 }, rect, 1000, 500);
  assert.deepEqual(p, { x: 500, y: 250 });
  const s = imageToScreen({ x: 0, y: 0 }, rect, 1000, 500);
  assert.deepEqual(s, { x: 10, y: 20 + 125 });
  const back = screenToImage(imageToScreen({ x: 321, y: 123 }, rect, 1000, 500), rect, 1000, 500);
  assert.ok(Math.abs(back.x - 321) < 1e-9 && Math.abs(back.y - 123) < 1e-9);
  // zona de barras queda fuera de la imagen
  assert.ok(screenToImage({ x: 10, y: 20 }, rect, 1000, 500).y < 0);
});

test('serialize/parse ida y vuelta', () => {
  const a: ImageAnnotations = {
    version: 1, width: 800, height: 600, scale: { unitsPerPx: 0.5, unit: 'cm' },
    shapes: [dim(10, 'x'), { id: 't', type: 'text', x1: 1, y1: 2, text: 'hola', color: '#fff', stroke: 2 }]
  };
  assert.deepEqual(parseAnnotations(serializeAnnotations(a)), a);
});

test('parse defensivo', () => {
  assert.equal(parseAnnotations('no json'), null);
  assert.equal(parseAnnotations(null), null);
  assert.equal(parseAnnotations({ version: 2, width: 1, height: 1, shapes: [] }), null);
  assert.equal(parseAnnotations({ version: 1, width: 0, height: 1, shapes: [] }), null);
  const r = parseAnnotations({
    version: 1, width: 100, height: 100,
    scale: { unitsPerPx: -1, unit: 'cm' },
    shapes: [
      { id: '1', type: 'rect', x1: 0, y1: 0, x2: 5, y2: 5, color: '#000', stroke: 2 },
      { id: '2', type: 'rect', x1: NaN, y1: 0, x2: 5, y2: 5, color: '#000', stroke: 2 },
      { id: '3', type: 'star', x1: 0, y1: 0, x2: 5, y2: 5, color: '#000', stroke: 2 },
      { id: '4', type: 'text', x1: 0, y1: 0, color: '#000', stroke: 2 },
      null, 5
    ]
  });
  assert.ok(r);
  assert.equal(r!.scale, undefined);
  assert.deepEqual(r!.shapes.map(s => s.id), ['1']);
});

test('createShapeId genera ids únicos', () => {
  const ids = new Set(Array.from({ length: 100 }, createShapeId));
  assert.equal(ids.size, 100);
});

test('parseRealLength: decimales con coma o punto y rechazo de separador de miles ambiguo', async () => {
  const { parseRealLength } = await import('../src/lib/imageAnnotations.ts');
  assert.deepEqual(parseRealLength('60'), { ok: true, value: 60 });
  assert.deepEqual(parseRealLength('1,25'), { ok: true, value: 1.25 });
  assert.deepEqual(parseRealLength(' 0.8 '), { ok: true, value: 0.8 });
  assert.equal(parseRealLength('1.200').ok, false);
  assert.equal(parseRealLength('1,200').ok, false);
  assert.deepEqual(parseRealLength('1200'), { ok: true, value: 1200 });
  assert.equal(parseRealLength('0').ok, false);
  assert.equal(parseRealLength('abc').ok, false);
  assert.equal(parseRealLength('1.2.3').ok, false);
});
