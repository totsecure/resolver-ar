/* RED/GREEN — en grupos el bot atiende SOLO comandos.
 * Pedido 2026-12-17: "solo quiero que reciba comandos, no quiero que se una a
 * las charlas". En privado no cambia: DNI pelado, patente y texto libre siguen.
 * En grupo se ignoran antes de rutear: DNI pelado, patente y texto libre.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bot = fs.readFileSync(new URL('../../bot/consultas.js', import.meta.url), 'utf8');

test('grupo: corta todo texto que no empieza con / antes de rutear', () => {
  assert.match(bot, /if \(enGrupo && !texto\.startsWith\('\/'\)\) return;/,
    'falta el filtro de solo comandos en grupos');
});

test('grupo: comandos ajenos se ignoran sin ayuda', () => {
  assert.match(bot, /if \(enGrupo\) return;\s*await enviar\(chat, 'Comando desconocido:/,
    'los comandos de otros bots no deben molestar en grupos');
});

test('el filtro esta despues de definir enGrupo y texto', () => {
  const iGrupo = bot.indexOf('const enGrupo = Number(chat) < 0;');
  const iTexto = bot.indexOf("const texto = typeof msg.text");
  const iFiltro = bot.indexOf("if (enGrupo && !texto.startsWith('/')) return;");
  assert.ok(iGrupo >= 0 && iTexto > iGrupo && iFiltro > iTexto, 'orden incorrecto');
});
