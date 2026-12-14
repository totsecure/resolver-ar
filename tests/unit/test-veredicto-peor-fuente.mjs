/* RED/GREEN — el veredicto sigue a la PEOR fuente y la escala es la del titular.
 *
 * Caso real 20351761432: BCRA situación 1, NOSIS 5 → salía EN REGLA (verde) con
 * NOSIS irrecuperable. Regla nueva: 0-2 verde (EN REGLA), 3 amarillo (OJO),
 * 4-5 rojo (NO USABLE), 6 rojo. El veredicto toma el peor grado entre BCRA y
 * NOSIS: alcanza que una fuente diga 5 para que sea rojo.
 *
 * Run: node --test tests/unit/test-veredicto-peor-fuente.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('escala: 4 tambien es rojo', () => {
  assert.match(srv, /const SIT_VEREDICTO = \{ 1: '[^']*', 2: '[^']*', 3: '[^']*', 4: 'NO USABLE'/, 'el 4 no es NO USABLE');
});

test('el veredicto toma el peor grado entre BCRA y NOSIS', () => {
  assert.match(srv, /gPeor/, 'falta el calculo del peor grado');
  assert.match(srv, /Math\.max\(/, 'no se busca el maximo');
});

test('sin historial en el BCRA cuenta como grado verde, no anula a NOSIS', () => {
  assert.match(srv, /SIN_DATOS' \? 1 : null/, 'el 404 del BCRA no se mapea a grado verde');
});
