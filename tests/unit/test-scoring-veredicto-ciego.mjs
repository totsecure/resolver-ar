/* GREEN-keeper — veredicto honesto segun el CUIL este confirmado o no.
 *
 * Caso real 2026-12-14: /scoring devolvia 🟩 EN REGLA cuando el BCRA daba 404
 * en 6 CUILs ADIVINADOS y NOSIS no tenia informe: verde apoyado en nada. Ahora
 * ese caso es 🟨 SIN DEUDA CONOCIDA (CUIL sin confirmar) — amarillo, que segun
 * la doctrina del propio server es "se duda". El verde pleno queda reservado a
 * CUIL confirmado (BCRA/RENAPER/padron/AFIP, o el CUIL del informe NOSIS si
 * esta entre los probados).
 *
 * Run: node --test tests/unit/test-scoring-veredicto-ciego.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('CUIL a ciegas + BCRA 404 -> veredicto amarillo con aviso', () => {
  assert.match(srv, /SIN DEUDA CONOCIDA \(CUIL sin confirmar/, 'falta el veredicto amarillo del caso ciego');
  assert.match(srv, /probado a ciegas/, 'falta el aviso de ciego');
});

test('el verde pleno se decide por CUIL confirmado (no siempre verde)', () => {
  assert.match(srv, /cuilFuente \|\| informeCuilProbado\(/, 'el verde no depende de la confirmacion del CUIL');
});

test('el CUIL del informe NOSIS cuenta como confirmacion si esta entre los probados', () => {
  assert.match(srv, /const informeCuilProbado =/, 'falta el helper informeCuilProbado');
  assert.match(srv, /probados \|\| \[\]\)\.includes\(c\)/, 'el helper no compara contra los CUIL probados');
});
