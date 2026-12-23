/* RED/GREEN — el informe NOSIS se espera aunque ARGOS venga mudo o no haya CUIL.
 *
 * Antes, la espera (informeDeDni -> tope -> Promise.race(informeFresco)) vivia
 * dentro de la rama `else` con CUIL: con ARGOS mudo (!a.nombreCompleto) el
 * scoring salia en 2s con solo "BCRA titular ... - sin nombre en ARGOS" y cero
 * lineas (NOSIS). El hoist la sube ANTES de las ramas, mismo TOPE_INFORME_MS y
 * mismo fallback de tope.
 *
 * Run: node --test tests/unit/test-hoist-informe-bcra.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const ini = srv.indexOf('async function armarScoring');
const fin = srv.indexOf('/* GET /cartera/:dni', ini);
const cuerpo = srv.slice(ini, fin);
const desdeEspera = cuerpo.slice(cuerpo.indexOf('HOIST: la espera va ANTES de las ramas'));

test('la espera del informe va ANTES del gate !a.nombreCompleto', () => {
  const espera = desdeEspera.indexOf('let inf = informe.informeDeDni(dni)');
  const gate = desdeEspera.indexOf('if (!a || !a.nombreCompleto)');
  assert.ok(espera >= 0, 'no hay espera del informe');
  assert.ok(gate >= 0, 'no hay gate de ARGOS mudo');
  assert.ok(espera < gate, 'la espera quedo dentro de la rama con CUIL');
});

test('la espera conserva el race con TOPE_INFORME_MS y el fallback a null', () => {
  const iniEspera = desdeEspera.indexOf('let inf = informe.informeDeDni(dni)');
  const finEspera = desdeEspera.indexOf('const infT =', iniEspera);
  const bloque = desdeEspera.slice(iniEspera, finEspera);
  assert.match(bloque, /TOPE_INFORME_MS - \(Date\.now\(\) - arranque\)/, 'ya no usa el tope restante');
  assert.match(bloque, /Promise\.race\(\[informe\.informeFresco\(dni\)\.catch\(\(\) => null\), tope\]\)/, 'se perdio el fallback de tope');
});

test('b.estado conserva su semantica en el render', () => {
  assert.match(cuerpo, /b && b\.estado === 'DISPONIBLE'/);
  assert.match(cuerpo, /b && b\.estado === 'SIN_DATOS'/);
  assert.match(cuerpo, /if \(b && b\.estado === 'DISPONIBLE'\) \{/, 'falta el detalle BCRA cuando hay informe');
});

test('el veredicto usa el informe que se acaba de esperar (manda la peor fuente)', () => {
  const espera = cuerpo.indexOf('let inf = informe.informeDeDni(dni)');
  const infT = cuerpo.indexOf('const infT = inf || informe.informeDeDni(dni)');
  const ver = cuerpo.indexOf('const gNosis = infT');
  assert.ok(espera >= 0 && infT > espera && ver > infT, 'infT se calcula antes de la espera: el veredicto no ve el informe recien llegado');
});
