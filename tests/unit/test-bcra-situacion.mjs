/* RED/GREEN — datos de la Central de Deudores que hoy se tiran a la basura.
 *
 * La consulta publica del BCRA (bcra.gob.ar/situacion-crediticia) muestra
 * exactamente el informe de la API centraldedeudores, endpoint por endpoint:
 * situacion por entidad con sus banderas, cheques rechazados y los 24 meses
 * de historial. Nuestro codigo solo lee entidad/situacion/monto del periodo
 * actual: pierde dias de atraso, refinanciaciones, recategorizacion
 * obligatoria, situacion juridica, irrecuperable por disposicion tecnica,
 * revisión, proceso judicial, cheques y todo el historial.
 *
 * Fixtures recortados de respuestas reales (GIRARD 20424769542, y un caso con
 * cheques armado sobre el ejemplo del manual oficial).
 *
 * Run: node --test tests/unit/test-bcra-situacion.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resumir, nombreEntidad } from '../../lib/bcra-situacion.js';
import fs from 'node:fs';

const deudas = {
  status: 200,
  results: {
    identificacion: 20424769542,
    denominacion: 'GIRARD JOSE RAMON',
    periodos: [{
      periodo: '202610',
      entidades: [
        { entidad: 'RECUPERO DE ACTIVOS FIDEICOMISO FINANCIERO', situacion: 5, monto: 123.0, diasAtrasoPago: 0, refinanciaciones: true, recategorizacionOblig: false, situacionJuridica: false, irrecDisposicionTecnica: false, enRevision: false, procesoJud: false },
        { entidad: 'NARANJA DIGITAL CIA FINANCIERA', situacion: 5, monto: 44.0, diasAtrasoPago: 95, refinanciaciones: false, recategorizacionOblig: true, situacionJuridica: true, irrecDisposicionTecnica: false, enRevision: false, procesoJud: true }
      ]
    }]
  }
};

const cheques = {
  status: 200,
  results: {
    identificacion: 20424769542,
    denominacion: 'GIRARD JOSE RAMON',
    causales: [{
      causal: 'SIN FONDOS',
      entidades: [{
        entidad: 11,
        detalle: [
          { nroCheque: 752395, fechaRechazo: '2026-11-04', monto: 150000, fechaPago: null, fechaPagoMulta: null, estadoMulta: 'IMPAGA', ctaPersonal: true },
          { nroCheque: 752401, fechaRechazo: '2026-10-22', monto: 330000, fechaPago: '2026-10-30', fechaPagoMulta: null, estadoMulta: 'IMPAGA', ctaPersonal: true }
        ]
      }]
    }]
  }
};

const historicas = {
  status: 200,
  results: {
    identificacion: 20424769542,
    denominacion: 'GIRARD JOSE RAMON',
    periodos: [
      ...Array.from({ length: 14 }, () => ({ periodo: '202510', entidades: [{ entidad: 'X', situacion: 5, monto: 1 }] })),
      ...Array.from({ length: 10 }, () => ({ periodo: '202503', entidades: [{ entidad: 'X', situacion: 1, monto: 1 }] }))
    ]
  }
};

const etiquetas = (lineas) => lineas.map(l => l.etiqueta);

test('los dias de atraso no se pierden', () => {
  const l = resumir({ deudas });
  const atraso = l.find(x => x.etiqueta === 'ATRASO');
  assert.ok(atraso, 'falta la linea ATRASO con el maximo de diasAtrasoPago');
  assert.match(atraso.valor, /95/);
});

test('las banderas de la entidad se informan', () => {
  const txt = JSON.stringify(resumir({ deudas }));
  for (const palabra of ['refinanciada', 'recategorizacion obligatoria', 'situacion juridica', 'proceso judicial']) {
    assert.match(txt, new RegExp(palabra, 'i'), 'falta la bandera: ' + palabra);
  }
});

test('cheques rechazados: monto, causal y multa impaga', () => {
  const l = resumir({ deudas, cheques });
  const ch = l.find(x => x.etiqueta === 'CHEQUES BCRA');
  assert.ok(ch, 'falta la linea de cheques rechazados');
  assert.match(ch.valor, /2 rechazados/);
  assert.match(ch.valor, /\$ ?480\.000/);
  const det = l.filter(x => x.etiqueta === '');
  assert.ok(det.some(d => /SIN FONDOS/.test(d.valor) && /150\.000/.test(d.valor) && /multa IMPAGA/.test(d.valor)), 'falta el detalle por cheque');
  assert.ok(det.some(d => /30\/10\/2026/.test(d.valor)), 'falta la fecha de pago del cheque levantado');
});

test('pagado sin multa impaga cuenta distinto que impago', () => {
  const l = resumir({ deudas: null, cheques });
  assert.match(l[0].valor, /1 pagado|1 levantado/i);
});

test('historial: meses en la peor situacion', () => {
  const l = resumir({ deudas, historicas });
  const h = l.find(x => x.etiqueta === 'HISTORIAL');
  assert.ok(h, 'falta la linea HISTORIAL');
  assert.match(h.valor, /14 de 24 meses en situacion 5/);
});

test('sin cheques (404) no se inventa linea', () => {
  const l = resumir({ deudas, cheques: { status: 404, errorMessages: ['No se encontró datos'] } });
  assert.ok(!etiquetas(l).includes('CHEQUES BCRA'));
});

test('todo vacio devuelve lista vacia', () => {
  assert.deepEqual(resumir({}), []);
});

test('multa paga se informa con su fecha', () => {
  const ch = { status: 200, results: { causales: [{ causal: 'SIN FONDOS', entidades: [{ entidad: 1, detalle: [
    { nroCheque: 536, fechaRechazo: '2022-02-25', monto: 1152810, fechaPago: null, fechaPagoMulta: '2022-03-10', estadoMulta: null }] }] }] } };
  const det = resumir({ cheques: ch }).filter(x => x.etiqueta === '');
  assert.match(det[0].valor, /multa paga 10\/03\/2022/);
});

test('el codigo de entidad se traduce al nombre del banco', () => {
  const ch = { status: 200, results: { causales: [{ causal: 'SIN FONDOS', entidades: [{ entidad: 11, detalle: [
    { nroCheque: 1, fechaRechazo: '2026-11-04', monto: 1000, fechaPago: null, fechaPagoMulta: null, estadoMulta: 'IMPAGA' }] }] }] } };
  const det = resumir({ cheques: ch }, { entidades: { 11: 'BANCO DE LA NACION ARGENTINA' } }).filter(x => x.etiqueta === '');
  assert.match(det[0].valor, /BANCO DE LA NACION ARGENTINA/);
  assert.doesNotMatch(det[0].valor, /ent 11/);
});

test('sin tabla de entidades cae a "ent N"', () => {
  assert.equal(nombreEntidad(11), 'ent 11');
});

test('multa IMPAGA baja un veredicto EN REGLA a OJO', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /chequesImpagos/);
  assert.match(srv, /multa IMPAGA en el BCRA/);
  assert.match(srv, /EN REGLA/);
});

test('la situacion del BCRA sale siempre, antes de las ramas de ARGOS', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const ini = srv.indexOf('=== SCORING CREDITICIO (BCRA) ===');
  const i = srv.indexOf("SITUACION', semaforo(sitB)", ini);
  assert.ok(i > ini, 'no se imprime la situacion del BCRA');
  assert.ok(i < srv.indexOf('if (!a || !a.nombreCompleto)', ini), 'la situacion quedo despues de la rama sin nombre');
  assert.match(srv, /SIT_BCRA = \{ 0:/, 'el mapa no contempla la situacion 0');
  assert.doesNotMatch(srv, /'DETALLE BCRA'/, 'quedo el rotulo viejo DETALLE BCRA');
});

test('/scoring oficial no espera NOSIS', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const ini = srv.indexOf('async function armarScoring');
  const cuerpo = srv.slice(ini, srv.indexOf('/* GET /cartera/:dni', ini));
  assert.match(cuerpo, /const soloOficial = !!opciones\.soloOficial/, 'falta el modo oficial');
  assert.match(cuerpo, /if \(!inf && !soloOficial\) \{/, 'el modo oficial sigue esperando el informe');
  assert.match(srv, /oficial === '1'/, 'la ruta no lee ?oficial=1');
  const bot = fs.readFileSync(new URL('../../bot/stock.js', import.meta.url), 'utf8');
  assert.match(bot, /\/scoring\/' \+ dni \+ '\?oficial=1/, 'el bot no pide el modo oficial');
});

test('el detalle del BCRA ya no depende de la flag', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /const sc = \(cuit && !bcraCaido\(\)\)/, 'el bloque sigue detras de BCRA_DETALLE');
});

test('si el BCRA trae cheques, la linea NOSIS se rotula CHEQUES NOSIS', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /hayChequesBcra \? 'CHEQUES NOSIS' : 'CHEQUES'/);
});

test('la escala de colores del titular queda clavada (1-2 verde, 3 amarillo, 4-6 rojo)', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const mapa = "const SIT_EMOJI = { 1: '\\u{1F7E9}', 2: '\\u{1F7E9}', 3: '\\u{1F7E8}', 4: '\\u{1F7E5}', 5: '\\u{1F7E5}', 6: '\\u{1F7E5}' };";
  assert.ok(srv.includes(mapa), 'cambiaron los colores de la escala');
  assert.ok(srv.includes("const SIT_VEREDICTO = { 1: 'EN REGLA', 2: 'EN REGLA', 3: 'OJO', 4: 'NO USABLE', 5: 'NO USABLE', 6: 'NO USABLE' }"), 'cambio la escala del veredicto');
  assert.match(srv, /L\.push\(F\('SITUACION', semaforo\(sitB\)/, 'la situacion no usa el semaforo');
  assert.match(srv, /con multa IMPAGA en el BCRA\)'/, 'el cheque no baja a amarillo');
  assert.doesNotMatch(srv, /cheques rechazados con multa IMPAGA[\s\S]{0,40}NO USABLE/, 'el cheque no deberia saltar a rojo');
});

test('el detalle tiene tope propio y no repite el GET de deudas', () => {
  const srv = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(srv, /Promise\.race\(\[\s*consultarSituacion\(cuit, \{ crudo: b && b\.crudo \}\)/, 'se perdio el paso del crudo o el tope');
  assert.match(srv, /setTimeout\(\(\) => r\(null\), 2500\)/, 'no hay tope de 2,5s para el detalle');
  const mod = fs.readFileSync(new URL('../../lib/bcra-situacion.js', import.meta.url), 'utf8');
  assert.match(mod, /opciones\.crudo \? Promise\.resolve/, 'el modulo no reusa las deudas');
  assert.match(mod, /TTL_HIST/, 'no hay cache del historial');
});
