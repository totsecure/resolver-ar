/* RED/GREEN — stub honesto cuando ARGOS y BCRA fallan a la vez.
 *
 * Caso real 2026-12-13 23:08 (grupo Telepagos, /scoring 20657432):
 *   ARGOS mudo + BCRA con error -> el scoring imprimia
 *     "DNI x - ARGOS SIN DATOS (dni inexistente o falla temporal)"
 *     "BCRA  no consultado"          <- mentira: se consulto N veces
 *   sin veredicto ni pista de reintento. El texto debe ser honesto:
 *   decir que el BCRA no respondio, cuantos CUIL se probaron, y pedir reintento.
 *
 * Run: node --test tests/unit/test-scoring-stub-honesto.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('rama ARGOS-mudo: BCRA caido dice "no respondio" + CUILs probados + reintento', () => {
  // El literal del stub viejo moria en 'no consultado' sin contexto.
  assert.ok(!/:\s*'no consultado'/.test(srv), 'sigue el stub viejo "no consultado"');
  assert.match(srv, /no respondio \(probamos '\s*\+\s*cuitsProbados\.length/, 'falta el mensaje honesto con cantidad de CUIL');
  assert.match(srv, /Reintent[aá] en un par de minutos/, 'falta la pista de reintento');
});
