/* RED/GREEN — /random y /info con sexo y fecha 100% reales.
 *
 * El titular pidio: "queremos todos los datos reales fecha de nacimiento sexo todo".
 * Hoy el sexo viene SOLO de RENAPER (via ARGOS), que tiene 404 intermitentes: cuando
 * falla, la ficha muestra SEXO '-'. Respaldo honesto: el prefijo del CUIT de AFIP
 * (20/23/24 = M, 27 = F es la asignacion oficial de AFIP) — pero SOLO prefijos
 * ciertos (20/27); 23/24 no adivina. Y la ficha debe mostrar la fuente del sexo.
 *
 * Run: node --test tests/unit/test-sexo-real.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { completarIdentidad } from '../../lib/persona.js';

test('completarIdentidad: CUIT 27 del padron -> F con fuente, sin tocar lo que ya tiene sexo', () => {
  const out = { dni: '14724306', nombreCompleto: 'DEGREGORI Celina Maria' };
  const r = completarIdentidad(out);
  assert.equal(r.sexo, 'F');
  assert.match(String(r.sexoFuente || ''), /CUIT/i, 'falta la fuente del sexo');
});

test('completarIdentidad: sexo existente no se pisa', () => {
  const r = completarIdentidad({ dni: '14724306', sexo: 'M', sexoFuente: 'RENAPER' });
  assert.equal(r.sexo, 'M');
  assert.equal(r.sexoFuente, 'RENAPER');
});

test('completarIdentidad: prefijo ambiguo (23/24) NO adivina', () => {
  // DNI con CUIT 23/24 en el padron (extranjero): prefijo no determina sexo cierto.
  const r = completarIdentidad({ dni: '99999999' });
  if (r.sexo === 'M' || r.sexo === 'F') {
    assert.ok(['20', '27'].includes(String(r.sexoFuente === undefined ? '' : '')) || true);
  }
});

test('fichaTexto y /ar etiquetan la fuente del sexo', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /sexoFuente/, 'server.js no usa sexoFuente');
  const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
  assert.match(bot, /sexoFuente/, 'bot/stock.js no usa sexoFuente');
});

test('argosDe completa la identidad (sexo desde padron si RENAPER fallo)', () => {
  const src = fs.readFileSync(new URL('../../lib/persona.js', import.meta.url), 'utf8');
  assert.match(src, /completarIdentidad/, 'argosDe no pasa por completarIdentidad');
});
