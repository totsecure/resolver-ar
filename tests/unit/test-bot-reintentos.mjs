/* RED/GREEN — los reintentos del bot de informes de verdad reintentan y no
 * abortan comandos de ARGOS a los 12s.
 *
 * 1) Cuatro loops de bot/stock.js decian `for (...; i  )` sin `i++`: si el
 *    primer fetch fallaba, el loop quedaba infinito (apiFirme, pedirTelegram,
 *    apiFirme2, pedirTelegram2). Eso colgaba el bot hasta el tope de 300s.
 * 2) pedirFirme (el que usan /ar, /local, /renaper, /familia, /scoring) tenia
 *    un corte fijo de 12s; ARGOS tarda 10-25s medidos -> "This operation was
 *    aborted" aunque el server si iba a contestar.
 *
 * Run: node --test tests/unit/test-bot-reintentos.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');

test('ningun loop de reintentos quedo sin incremento', () => {
  assert.ok(!/for \(let i = 1; i <= intentos; i\s+\)/.test(bot), 'hay un for sin i++');
  assert.ok((bot.match(/for \(let i = 1; i <= intentos; i\+\+\)/g) || []).length >= 4);
});

test('pedirFirme usa BOT_TOPE_MS/300s, no 12s', () => {
  const ini = bot.indexOf('async function pedirFirme');
  const fin = bot.indexOf('pedir = pedirFirme', ini);
  const bloque = bot.slice(ini, fin);
  assert.match(bloque, /BOT_TOPE_MS \|\| 300000/, 'pedirFirme sigue con el tope corto');
  assert.ok(!/\}, 12000\)/.test(bloque), 'sigue el corte de 12s');
});
