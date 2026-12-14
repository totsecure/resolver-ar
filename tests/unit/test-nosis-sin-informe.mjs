/* RED/GREEN — no decir "volve a consultar" cuando NOSIS ya dijo que no tiene
 * informe para ese DNI (404 definitivo, penalidad 15 min). Caso real: con el
 * BCRA DISPONIBLE, el bloque NOSIS mostraba "todavia no respondio" y el verde
 * invitaba a reintentar al pedo.
 *
 * Run: node --test tests/unit/test-nosis-sin-informe.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const inf = fs.readFileSync(new URL('../../lib/argos-informe.js', import.meta.url), 'utf8');

test('argos-informe expone sinInforme()', () => {
  assert.match(inf, /export function sinInforme\(/, 'falta sinInforme');
});

test('server elige el texto del bloque NOSIS segun sinInforme()', () => {
  assert.match(srv, /textoNosis/, 'server no usa textoNosis');
  assert.ok(!/L\.push\(F\('NOSIS', ESPERA_NOSIS\)\)/.test(srv), 'queda algun push crudo de ESPERA_NOSIS');
});
