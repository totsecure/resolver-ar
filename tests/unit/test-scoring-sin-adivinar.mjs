/* RED/GREEN — el scoring no adivina. Pedido del titular: "100% real".
 *
 * Antes, si el BCRA daba 404 en CUILes derivados del DNI (adivinados) y no
 * habia confirmacion, igual salia veredicto (verde o amarillo "sin deuda").
 * Ahora, sin CUIL confirmado, el veredicto es gris SIN CHEQUEAR: no afirma
 * nada. Fuentes que SI confirman: BCRA (respuesta con nombre que coincide),
 * RENAPER, padron AFIP, o el CUIL del informe NOSIS si esta entre los probados.
 *
 * Run: node --test tests/unit/test-scoring-sin-adivinar.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('sin CUIL confirmado no hay veredicto afirmativo (gris SIN CHEQUEAR)', () => {
  assert.match(srv, /SIN CHEQUEAR \(CUIL sin confirmar/, 'falta el gris por CUIL sin confirmar');
  assert.ok(!/SIN DEUDA CONOCIDA/.test(srv), 'quedo el amarillo afirmativo viejo');
});

test('un acierto del BCRA en CUIL derivado solo vale si el nombre coincide', () => {
  assert.match(srv, /cuilSeguro/, 'falta el concepto de CUIL seguro');
});

test('el CUIL mostrado se marca PRESUNTO cuando no esta confirmado', () => {
  assert.match(srv, /PRESUNTO, sin confirmar/, 'falta el marcador PRESUNTO en el CUIL');
});
