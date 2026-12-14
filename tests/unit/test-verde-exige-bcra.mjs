/* RED/GREEN — doctrina de certeza del veredicto.
 *
 * Reglas (fijadas 2026-12-14, "100% certero"):
 *   ROJO   si cualquier fuente da 4, 5 o 6 (manda la peor).
 *   AMARILLO si la peor es 3, o si SOLO NOSIS tiene grado (el BCRA no hablo).
 *   VERDE  solo si el BCRA respondio con 1-2 y NOSIS no dice peor.
 *   GRIS   si no hay grado o el CUIL no esta confirmado.
 * El BCRA es el registro oficial: sin su respuesta no se afirma "en regla".
 *
 * Run: node --test tests/unit/test-verde-exige-bcra.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('verde exige que el BCRA haya respondido', () => {
  assert.match(srv, /bcraHablo/, 'falta el flag de BCRA que hablo');
  assert.match(srv, /bcraHablo && \(gBcra == null \|\| gBcra <= 2\)/, 'el verde no exige respuesta del BCRA');
});

test('sin BCRA pero con NOSIS verde -> amarillo, no verde', () => {
  assert.match(srv, /BCRA no respondio; NOSIS no registra deuda/, 'falta el amarillo por falta de BCRA');
});

test('rojo si cualquier fuente da 4 o mas', () => {
  assert.match(srv, /gPeor >= 4/, 'falta la regla de rojo por peor >= 4');
});
