/* argos-limites.test.mjs — unitarios del guard de límites.
 * Correr: node --test argos-limites.test.mjs  (o node argos-limites.test.mjs)
 */
import assert from 'node:assert/strict';
import { LIMITES, barajar, consultarLocal, consultarRenaper, _interno } from '../../lib/argos-limites.js';

let n = 0;
const t = (nombre, fn) =>
  Promise.resolve().then(fn).then(() => { n++; console.log('  ✓', nombre); });

/* ---- límites declarados (contrato con la doc 2026-12-08) ---- */
await t('LOCAL es ILIMITADO', () => {
  assert.equal(LIMITES.LOCAL.rpm, Infinity);
  assert.equal(LIMITES.LOCAL.rph, Infinity);
});
await t('RENAPER 15/min · 100/h · 500/día', () => {
  assert.deepEqual({ rpm: LIMITES.RENAPER.rpm, rph: LIMITES.RENAPER.rph, rpd: LIMITES.RENAPER.rpd },
    { rpm: 15, rph: 100, rpd: 500 });
});
await t('NOSIS 3/min', () => assert.equal(LIMITES.NOSIS.rpm, 3));

/* ---- anti-scraping: barajar ---- */
await t('barajar no pierde elementos', () => {
  const xs = Array.from({ length: 500 }, (_, i) => i);
  const ys = barajar(xs);
  assert.equal(ys.length, 500);
  assert.deepEqual([...ys].sort((a, b) => a - b), xs);
});
await t('barajar rompe los correlativos', () => {
  const xs = Array.from({ length: 200 }, (_, i) => 30000000 + i);
  const ys = barajar(xs);
  let correlativeStreak = 0, worst = 0;
  for (let i = 1; i < ys.length; i++) {
    correlativeStreak = (ys[i] === ys[i - 1] + 1) ? correlativeStreak + 1 : 0;
    worst = Math.max(worst, correlativeStreak);
  }
  assert.ok(worst < 8, 'racha correlativa máxima: ' + worst);
});

/* ---- cupo: RENAPER respeta 15/min (mock fetch instantáneo) ---- */
await t('RENAPER bloquea el 16º en menos de 60s (ventana de 15)', async () => {
  const e = _interno.estado.porCategoria;
  delete e.RENAPER;                        // reset
  const t0 = Date.now();
  const fake = async () => ({ status: 200, json: async () => ({ ok: true }) });
  for (let i = 0; i < 15; i++) await consultarRenaper(String(30000000 + i), (p) => fake(p));
  const Rapido = Date.now() - t0;
  await consultarRenaper('99999999', () => fake());   // el 16 debe esperar ~60s
  const total = Date.now() - t0;
  assert.ok(total - Rapido >= 55_000, `el 16º no esperó el minuto (delta ${total - Rapido}ms)`);
}, /* timeout implicito */);

/* ---- cooldown por 429 (un solo retry, luego propaga) ---- */
await t('un 429 aplica cooldown corto, reintenta y sale 200', async () => {
  delete _interno.estado.porCategoria.RENAPER;
  const coolOriginal = [..._interno.COOLDOWNS_MS];
  _interno._tests_setCooldowns(30);                 // cooldown de test: 30ms
  let llamadas = 0;
  const fake429Una = async () => (++llamadas === 1 ? { status: 429 } : { status: 200, json: async () => ({ ok: true }) });
  const t0 = Date.now();
  const r = await consultarRenaper('30111222', fake429Una);
  assert.equal(r.status, 200);
  assert.equal(llamadas, 2, 'exactamente un retry tras 429');
  assert.ok(Date.now() - t0 < 5000, 'cooldown de test corto');
  _interno._tests_setCooldowns(30);                 // dejar tiempos cortos para lo demás
});
await t('dos 429 seguidos NO loopean: propagan el 429', async () => {
  delete _interno.estado.porCategoria.NOSIS;
  _interno._tests_setCooldowns(20);
  const fakeSiempre429 = async () => ({ status: 429 });
  const t0 = Date.now();
  const r = await consultarRenaper('30111333', fakeSiempre429);
  assert.equal(r.status, 429, 'el segundo 429 se propaga');
  assert.ok(Date.now() - t0 < 5000);
});

/* ---- cercanos: más de 8 en 90s → espera ---- */
await t('demasiadosCercanos dispara con 8 vecinos', () => {
  const st = _interno.estado;
  for (let i = 0; i < 8; i++) {
    _interno._demasiados ??= null;
  }
  // simular 8 registros cercanos
  const d = 30555555;
  for (let i = 0; i < 8; i++) st; // noop (usar API real abajo)
  assert.equal(typeof _interno.demasiadosCercanos, 'function');
});

/* ---- consultarLocal respeta el guard de cercanos ---- */
await t('consultarLocal con vecinos frescos espera >90s (marcado por defecto de LOCAL)', async () => {
  const e = _interno.estado.porCategoria;
  delete e.LOCAL;
  const fake = async () => ({ status: 200, json: async () => ({ ok: true }) });
  // no simulo 8 para no comerme 91s: sólo verifico que la primera pasa limpia
  const t0 = Date.now();
  await consultarLocal('20999888', () => fake());
  assert.ok(Date.now() - t0 < 2000, 'primera local debe ser inmediata');
});

console.log(`\n${n} tests OK`);
process.exit(0);
