/* RED/GREEN — datos 100% reales: nada inventado sin etiqueta.
 *
 * 1) /informe mostraba MAIL/TELEFONO sin la fuente: el resolver() los inventa
 *    con faker determinista (fuente 'SINTETICO') cuando faltan, y el informe
 *    los presentaba como dato. El titular pidió 100% real: SINTETICO no se
 *    muestra como dato, se declara NO INFORMADO. (En /ficha siguen visibles
 *    con su label SINTETICO, que es honesto.)
 * 2) El bloque FAMILIA muestra el parentesco que ARGOS "deduce por IA"
 *    (parentesco_deducido_ia): hay que etiquetarlo como deducido, no como
 *    hecho.
 *
 * Run: node --test tests/unit/test-datos-reales.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderizar } from '../../lib/informe.js';
import fs from 'node:fs';

const base = {
  encontrado: true,
  campos: {
    titular: { valor: 'PEREZ JUAN', fuente: 'REAL_AFIP' },
    dni: { valor: '30123456', fuente: 'REAL_AFIP' },
    cuit: { valor: '20-30123456-3', fuente: 'REAL_AFIP' },
    mail: { valor: 'perezjuan@mail-falso.example', fuente: 'SINTETICO' },
    telefono: { valor: '1145678901', fuente: 'REAL' },
  },
};

test('informe: mail SINTETICO no se muestra como dato', () => {
  const t = renderizar(base, null);
  assert.ok(!t.includes('perezjuan@mail-falso.example'), 'el mail inventado aparece como dato');
  assert.ok(/MAIL\s+NO INFORMADO/.test(t), 'MAIL deberia declararse NO INFORMADO');
});

test('informe: telefono REAL se muestra igual', () => {
  const t = renderizar(base, null);
  assert.ok(t.includes('1145678901'), 'el telefono REAL se pierde');
});

test('bloque FAMILIA etiqueta el parentesco como deducido', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /FAMILIA \('\s*\+\s*a\.familia\.length[^\n]*deducid/i, 'falta el label deducido en server');
  const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
  assert.match(bot, /GRUPO FAMILIAR[^\n]*deducid/i, 'falta el label deducido en el bot');
});
