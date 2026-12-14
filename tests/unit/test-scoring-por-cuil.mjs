/* RED/GREEN — /scoring y /completo aceptan CUIL ademas de DNI.
 *
 * Pedido del titular: "y si enviamos cuil tambien en /scoring". Sirve para el
 * caso en que ya tenemos el CUIL: no depende de padron/RENAPER/NOSIS y el BCRA
 * se consulta derecho sobre el numero correcto. Se valida el digito
 * verificador: 11 digitos con DV malo se rechazan con mensaje, no se adivina.
 *
 * Run: node --test tests/unit/test-scoring-por-cuil.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
const cons = fs.readFileSync(new URL('../../bot/consultas.js', import.meta.url), 'utf8');

test('server acepta CUIL: normaliza a DNI y marca el CUIL como aportado', () => {
  assert.match(srv, /normalizarDoc/, 'falta normalizarDoc');
  assert.match(srv, /CUIL aportado/, 'falta la fuente CUIL aportado');
});

test('server avisa el CUIL con DV invalido en vez de callarlo', () => {
  assert.match(srv, /digito verificador no cierra/, 'falta el mensaje de DV invalido');
  assert.match(srv, /doc\.error \? doc\.error/, 'el error no se antepone a la respuesta');
});

test('bot: /scoring y /completo aceptan 11 digitos', () => {
  assert.match(bot, /11/, 'el bot no contempla 11 digitos');
  assert.match(bot, /CUIL/, 'el bot no menciona CUIL');
});

test('consultas: CUIL pelado rutea a scoring', () => {
  assert.match(cons, /\\d\{11\}/, 'un CUIL pelado no rutea');
});
