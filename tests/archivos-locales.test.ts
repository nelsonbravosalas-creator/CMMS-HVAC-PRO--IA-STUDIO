import assert from 'node:assert/strict';
import test from 'node:test';
import {
  arbolDeCarpetas, carpetaSugerida, formatoTamano, limpiarParteNombre, nombreSugerido, nombreUnico,
  normalizarCarpeta, siguienteEdicion
} from '../src/lib/archivosLocales/nombres';

test('nombre sugerido con documento, revisión, referencia y edición (convención P4)', () => {
  assert.equal(
    nombreSugerido({ documento: 'ITO-0001.003.CLI.12.26', revision: 'R00', referencia: 'OBS-04', edicion: 1 }),
    'ITO-0001.003.CLI.12.26_R00_OBS-04_ed1.jpg'
  );
});

test('el original no lleva sufijo de edición y la extensión se normaliza', () => {
  assert.equal(nombreSugerido({ documento: 'TCK-1042', referencia: 'FOTO-01', extension: '.JPEG' }), 'TCK-1042_FOTO-01.jpeg');
  assert.equal(nombreSugerido({ documento: '' }), 'archivo.jpg');
});

test('limpia tildes, espacios y caracteres prohibidos en nombres de archivo', () => {
  assert.equal(limpiarParteNombre('Observación 4: válvula/compresor?'), 'Observacion-4-valvula-compresor');
  assert.equal(limpiarParteNombre('..oculto..'), 'oculto');
});

test('carpeta sugerida con segmentos limpios; vacía va a «Sin clasificar»', () => {
  assert.equal(carpetaSugerida({ cliente: 'CLI', ubicacion: 'Obra 003', documento: 'ITO 0001', revision: 'R00' }), 'CLI/Obra 003/ITO 0001/R00');
  assert.equal(carpetaSugerida({ cliente: 'A/B', ubicacion: 'x:y' }), 'A-B/x-y');
  assert.equal(carpetaSugerida({}), 'Sin clasificar');
});

test('normalizar carpeta escrita por el usuario: sin vacíos, sin «..» y con / como separador', () => {
  assert.equal(normalizarCarpeta(' CLI // Obra 003 \\ ../ R00 '), 'CLI/Obra 003/R00');
  assert.equal(normalizarCarpeta('../..'), 'Sin clasificar');
});

test('nombre único dentro de la carpeta, sin distinguir mayúsculas', () => {
  assert.equal(nombreUnico('a.jpg', []), 'a.jpg');
  assert.equal(nombreUnico('a.jpg', ['A.JPG']), 'a-2.jpg');
  assert.equal(nombreUnico('a.jpg', ['a.jpg', 'a-2.jpg']), 'a-3.jpg');
  assert.equal(nombreUnico('sin-extension', ['sin-extension']), 'sin-extension-2');
});

test('siguiente edición: ed1 si no hay copias; si no, la mayor más uno', () => {
  assert.equal(siguienteEdicion([]), 1);
  assert.equal(siguienteEdicion([1, 3, undefined, 2]), 4);
});

test('árbol de carpetas con totales por rama', () => {
  const arbol = arbolDeCarpetas(['CLI/Obra 003/R00', 'CLI/Obra 003/R01', 'CLI/Obra 004', 'Sin clasificar']);
  assert.equal(arbol.archivos, 4);
  const cli = arbol.hijos.find((h) => h.nombre === 'CLI')!;
  assert.equal(cli.archivos, 3);
  const obra3 = cli.hijos.find((h) => h.nombre === 'Obra 003')!;
  assert.equal(obra3.archivos, 2);
  assert.deepEqual(obra3.hijos.map((h) => h.ruta), ['CLI/Obra 003/R00', 'CLI/Obra 003/R01']);
});

test('formato de tamaño legible', () => {
  assert.equal(formatoTamano(512), '512 B');
  assert.equal(formatoTamano(2048), '2 KB');
  assert.equal(formatoTamano(3 * 1024 * 1024 + 300 * 1024), '3,3 MB');
});
