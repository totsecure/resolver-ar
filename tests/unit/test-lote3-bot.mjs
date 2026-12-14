/* RED/GREEN — lote de 3 mejoras del bot consultas (2026-12-14).
 *
 * 1) Cruce cartera: lib/cartera.js carga NUESTRAS listas (Credicuotas mora CSV
 *    + rentas Córdoba DNI-líneas) y expone carteraDe()/lineasCartera(). Datos
 *    100% reales de nuestros archivos; archivo ausente o fila rota se salta.
 * 2) Server: /scoring y /completo anotan "=== CARTERA NUESTRA ===" solo si el
 *    DNI está; ruta /cartera/:dni directa.
 * 3) Bot: botones inline tras scoring/completo/ar (callback_query en
 *    allowed_updates + atenderCallback) y autoreparación 409 (3 en 5 min →
 *    exit(1); systemd Restart=always lo levanta).
 *
 * Run: node --test tests/unit/test-lote3-bot.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { carteraDe, lineasCartera } from '../../lib/cartera.js';

const srv = () => fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const bot = () => fs.readFileSync(new URL('../../bot/consultas.js', import.meta.url), 'utf8');

/* ---- 1) cartera ---- */
test('cartera: DNI de la mora Credicuotas devuelve entrada con monto y dias', () => {
  const e = carteraDe('34201332');
  assert.ok(e.length >= 1, '34201332 deberia estar en la mora (fixture salida_mora)');
  const c = e.find((x) => x.origen === 'CREDICUOTAS');
  assert.ok(c, 'falta el origen CREDICUOTAS');
  assert.equal(c.monto, 6649000);
  assert.equal(c.dias, 720);
  assert.ok(/365\+/.test(c.tramo || ''), 'tramo 365+ perdido');
});

test('cartera: DNI fuera de las listas devuelve [] (nunca inventa)', () => {
  assert.deepEqual(carteraDe('11111111'), []);
  assert.deepEqual(lineasCartera('11111111'), []);
});

test('cartera: archivo ausente no rompe (modulo se carga igual)', () => {
  // Si los datos/ no existen en el entorno de test, igual devuelve [] sin lanzar.
  assert.ok(Array.isArray(lineasCartera('30123456')));
});

/* ---- 2) server ---- */
test('server: cartera SOLO interna (ruta HTTP, no en scoring/completo de Telegram)', () => {
  const s = srv();
  assert.match(s, /\/cartera\/:dni/, 'falta la ruta /cartera/:dni (uso interno)');
  assert.match(s, /lineasCartera/, 'server no usa el modulo cartera');
  assert.ok(!/CARTERA NUESTRA/.test(s), 'el bloque de cartera sigue saliendo por Telegram');
});

/* ---- 3) bot ---- */
test('bot: callback_query habilitado y atendido', () => {
  const b = bot();
  assert.match(b, /'callback_query'/, 'allowed_updates sin callback_query');
  assert.match(b, /atenderCallback/, 'falta el handler de callbacks');
  assert.match(b, /answerCallbackQuery/, 'falta el answer (spinner infinito)');
});

test('bot: botones post-ficha con las 4 acciones', () => {
  const b = bot();
  for (const c of ['familia', 'domicilios', 'pdf', 'renaper']) {
    assert.match(b, new RegExp("mas\\|" + c), 'falta el boton ' + c);
  }
});

test('bot: tormenta 409 -> 3 en 5 min reinicia (exit)', () => {
  const b = bot();
  assert.match(b, /errores409/, 'falta el contador de 409');
  assert.match(b, /process\.exit\(1\)/, 'falta el exit(1) de la tormenta');
});
