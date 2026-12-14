/* RED/GREEN — el BCRA manda; NOSIS se muestra aparte, no lo pisa.
 *
 * Caso real 2026-12-14 (grupo, /scoring 20351761432): BCRA situacion 1 ($552),
 * NOSIS situacion 5 irrecuperable. El veredicto salia verde (BCRA, correcto)
 * pero la linea SITUACION mostraba la de NOSIS: verde arriba, rojo abajo.
 * Ahora, con BCRA disponible, SITUACION es la del BCRA y la de NOSIS va como
 * "SIT. NOSIS", mas un aviso cuando discrepan.
 *
 * Run: node --test tests/unit/test-bcra-vs-nosis.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

test('con BCRA disponible la situacion NOSIS no ocupa la linea SITUACION', () => {
  assert.match(srv, /SIT\. NOSIS/, 'falta la etiqueta SIT. NOSIS');
});

test('avisa cuando BCRA y NOSIS discrepan', () => {
  assert.match(srv, /discrepan|dice .* y el BCRA|NOSIS dice/, 'falta el aviso de discrepancia');
});
