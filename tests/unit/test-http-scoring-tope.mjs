/* RED/GREEN — el HTTP del bot no corta un scoring que el server sí completa.
 * Caso real 2026-12-17: server 28,9s, bot abortaba a 25s y Telegram mostraba
 * "This operation was aborted". El cliente usa el mismo BOT_TOPE_MS (300s)
 * que la carrera del dispatcher.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
test('pedirTextoFirme usa BOT_TOPE_MS/300s, no 25s', () => {
  const ini = bot.indexOf('async function pedirTextoFirme');
  const fin = bot.indexOf('export async function pedirTexto', ini);
  const bloque = bot.slice(ini, fin);
  assert.ok(ini >= 0 && fin > ini);
  assert.match(bloque, /BOT_TOPE_MS \|\| 300000/, 'el HTTP sigue sin el tope largo');
  assert.ok(!/\}, 25000\)/.test(bloque), 'sigue el corte de 25s');
});
