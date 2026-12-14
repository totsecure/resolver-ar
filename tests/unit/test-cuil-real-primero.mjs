/* RED/GREEN — el CUIL se resuelve con FUENTES REALES antes de adivinar.
 *
 * Pedido del titular: "como hacemos para con solo el DNI decir el CUIL original
 * que necesitas, y con ese CUIL hacer el scoring". Las fuentes reales ya
 * existen y son gratis o baratas: padron AFIP (local), el propio ARGOS /local
 * (campo cuit, base ilimitada), RENAPER dedicado y el informe NOSIS. Hoy el
 * scoring las usaba TARDE (los derivados iban primero y quemaban llamadas del
 * BCRA en numeros inventados).
 *
 * Run: node --test tests/unit/test-cuil-real-primero.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const argos = fs.readFileSync(new URL('../../lib/argos.js', import.meta.url), 'utf8');

test('argos.interpretar mapea el cuit de la base local (hoy se descarta)', () => {
  assert.match(argos, /if \(d\.cuit\) out\.cuit =/, 'el campo cuit de /local no se mapea');
});

test('server: el CUIL de ARGOS entra como fuente real, sin llamada extra', () => {
  assert.match(srv, /cuilArgos/, 'server no usa el CUIL que ya trae ARGOS');
});

test('server: RENAPER dedicado se consulta antes que los prefijos derivados', () => {
  const iRen = srv.indexOf('argos.cuilDeRenaper(dni)');
  const iDer = srv.indexOf("for (const p of ['20', '27', '23', '24', '33'])");
  assert.ok(iRen > 0 && iDer > 0, 'no encuentro las dos marcas');
  assert.ok(iRen < iDer, 'RENAPER se consulta DESPUES de derivar prefijos');
});

test('server: los prefijos derivados quedan marcados como presuntos', () => {
  assert.match(srv, /derivados|PRESUNTO/, 'falta la marca de presunto');
});
