/* RED/GREEN — un fetch caido por un instante no tiene que perder el comando.
 *
 * Caso real 2026-12-23 00:29:32: el usuario mando /info 41250188 y el bot
 * contesto "stock ERROR chat=... cmd=info: fetch failed" a los 1.5s porque el
 * unico fetch (pedirFirme, sin reintentos) choco con el server justo cuando
 * systemd lo estaba reiniciando. Igual con "This operation was aborted".
 * Ahora pedirFirme reintenta los errores de red/timeout (no los HTTP).
 *
 * Run: node --test tests/unit/test-bot-transitorio.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const stock = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
const tg = fs.readFileSync(new URL('../../bot/telegram.js', import.meta.url), 'utf8');

test('pedirFirme reintenta errores transitorios', () => {
  const ini = stock.indexOf('async function pedirFirme');
  const fin = stock.indexOf('pedir = pedirFirme', ini);
  const bloque = stock.slice(ini, fin);
  assert.match(bloque, /fetch failed|AbortError|ECONNREFUSED|transitori/i, 'pedirFirme no reintenta errores de red/timeout');
  assert.match(bloque, /intentos/, 'falta loop de intentos');
});

test('el watchdog no relanza el server cada 5s si no puede con systemctl', () => {
  const ini = tg.indexOf('watchdog: server caido');
  const bloque = tg.slice(ini - 200, ini + 900);
  assert.match(bloque, /RESOLVER_SERVICIO/, 'falta la rama systemctl');
  assert.match(bloque, /cooldown|ultimaRelanzada|relanzada|ultimoRelanz/i, 'sin enfriamiento el watchdog reinicia en loop');
});
