/* GREEN-keeper: los topes quedan altos (scoring espera NOSIS completo). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('server espera NOSIS >= 240s por defecto', () => {
  const s = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const m = s.match(/SCORING_TOPE_INFORME_MS\s*\|\|\s*(\d+)/);
  assert.ok(m && Number(m[1]) >= 240000, 'TOPE_INFORME_MS default bajo');
});

test('bot tolera comandos largos (>=300s)', () => {
  const b = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
  const m = b.match(/BOT_TOPE_MS\s*\|\|\s*(\d+)/);
  assert.ok(m && Number(m[1]) >= 300000, 'BOT_TOPE_MS default bajo');
});
