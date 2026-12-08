/* RED/GREEN — familia y domicilios de ARGOS /local
 *
 * Verifica que interpretar('local', ...) mapee los campos que hoy caen al piso:
 *   - grupo_familiar_detectado  -> out.familia  (formato gordo: dni/nombre/edad/parentesco)
 *   - domicilios_padron_o_historicos -> out.domicilios
 *   - telefonos_asociados       -> out.telefonos (ademas del primero en out.telefono)
 *   - edad_actual               -> out.edad
 * Antes la familia SOLO venia del gordo (:5000, muerto) y /familia + el bloque
 * FAMILIA del /completo salian vacios con la base viva.
 *
 * Run: node --test tests/unit/test-argos-local-campos.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import mod from '../../lib/argos.js';
const interpretar = mod.interpretar;

const FIXTURE = {
  codigo_postal: '3240',
  correo_electronico: 'degregori.maria1961@hotmail.com',
  direccion_actual: '0 0',
  direccion_db: '0 0',
  dni: '14724306',
  domicilios_padron_o_historicos: ['0 0', 'BRASIL 736', '2000 MTS AL NORTE ESCUELA 16 0'],
  edad_actual: 64,
  fecha_nacimiento: '1961-12-12',
  grupo_familiar_detectado: [
    { dni: '28133977', nombre_completo: 'DEGREGORI Leopoldo Heber Ramon', edad: 45, parentesco_deducido_ia: 'Hijo/a', mismo_domicilio: false, domicilio: 'BARD SAVIO 966 (VILLAGUAY)' },
    { dni: '39032562', nombre_completo: 'DEGREGORI Camila Anahi', edad: 31, parentesco_deducido_ia: 'Hijo/a', mismo_domicilio: true },
  ],
  localidad: 'VILLAGUAY',
  nombre_completo: 'DEGREGORI Celina Maria',
  provincia: 'ENTRE RIOS',
  signo_zodiacal: 'Sagitario ♐',
  telefonos_asociados: ['3455435449', '3455621010'],
};

test('local: mapea grupo_familiar_detectado -> familia', () => {
  const o = interpretar('local', FIXTURE, '14724306');
  assert.ok(Array.isArray(o.familia), 'familia deberia ser array');
  assert.equal(o.familia.length, 2);
  assert.equal(o.familia[0].dni, '28133977');
  assert.equal(o.familia[0].nombre, 'DEGREGORI Leopoldo Heber Ramon');
  assert.equal(o.familia[0].edad, 45);
  assert.equal(o.familia[0].parentesco, 'Hijo/a');
});

test('local: mapea domicilios historicos', () => {
  const o = interpretar('local', FIXTURE, '14724306');
  assert.deepEqual(o.domicilios, ['0 0', 'BRASIL 736', '2000 MTS AL NORTE ESCUELA 16 0']);
});

test('local: telefonos multiples + primero en telefono', () => {
  const o = interpretar('local', FIXTURE, '14724306');
  assert.deepEqual(o.telefonos, ['3455435449', '3455621010']);
  assert.equal(o.telefono, '3455435449');
});

test('local: edad presente', () => {
  const o = interpretar('local', FIXTURE, '14724306');
  assert.equal(o.edad, 64);
});

test('local: sin arrays no inventa nada', () => {
  const o = interpretar('local', { dni: '14724306', nombre_completo: 'X Y' }, '14724306');
  assert.equal(o.familia, undefined);
  assert.equal(o.domicilios, undefined);
  assert.equal(o.telefonos, undefined);
});

test('renaper: NO trae familia (campo exclusivo de local)', () => {
  const o = interpretar('renaper', FIXTURE, '14724306');
  assert.equal(o.familia, undefined);
});
