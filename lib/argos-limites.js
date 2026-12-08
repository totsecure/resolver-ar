/* argos-limites.js — GUARD central de límites de ARGOS (incluir en el bot y el resolver).
 *
 * Fuente de verdad: ../rentas-cordoba/METODO-ARGOS.md (doc canónica 2026-12-08).
 * Este módulo existe para que NADIE en nuestro código patee el baneo: toda llamada a
 * ARGOS pasa por aqui y respeta las bolsas compartidas con jitter y cooldown.
 *
 * Import:
 *   const { consultarLocal, consultarRenaper, consultarNosis, barajar } = require('./argos-limites.js');
 *   // o ESM:
 *   import { consultarLocal, consultarRenaper, consultarNosis, barajar } from './argos-limites.js';
 */

'use strict';

/* ─────────────────── LÍMITES (doc 2026-12-08) ─────────────────── */
const LIMITES = Object.freeze({
  LOCAL: { rpm: Infinity, rph: Infinity, rpd: Infinity, nota: 'ILIMITADO (anti-correlativos sigue)' },
  RENAPER: { rpm: 15, rph: 100, rpd: 500 },   // global del pool de 10 IPs
  IA: { rpm: 15, rph: 100, rpd: 500 },
  NOSIS: { rpm: 3, rph: 100, rpd: 500 },
});

const HUBS = Object.freeze([
  'https://argosbot.info/api/v1',      // oficial con TLS
  'http://45.76.3.140:5100/api/v1',    // alternativa documentada
]);

/* Cooldowns aplicados cuando ARGOS avisa exceso (timeouts progresivos oficiales).
 * Lista mutable por comodidad de tests (_tests.setCooldowns). */
const COOLDOWNS_MS = [5, 15, 30, 60, 180, 360].map((m) => m * 60_000);
function _tests_setCooldowns(ms) { for (let i = 0; i < COOLDOWNS_MS.length; i++) COOLDOWNS_MS[i] = ms; }

/* ─────────────────── Estado global del proceso ─────────────────── */
const estado = {
  porCategoria: {},       // cat -> {ventana: [], diaFecha, diaUso, cooldownHasta, strikeN}
  ultimaHoraReinicio: null,
};

function base(cat) {
  if (!estado.porCategoria[cat]) {
    estado.porCategoria[cat] = { ventana: [], diaFecha: null, diaUso: 0, cooldownHasta: 0, strikeN: 0 };
  }
  return estado.porCategoria[cat];
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/* Asegura cupo en minutos/horas/días + cooldown activo. Espera lo necesario. */
async function esperaCupo(cat) {
  const lim = LIMITES[cat];
  const e = base(cat);
  const ahora = Date.now();

  if (e.cooldownHasta > ahora) {
    const falta = e.cooldownHasta - ahora;
    console.log(`[argos-limites] cooldown activo (${Math.ceil(falta / 60_000)} min) para ${cat}`);
    await dormir(falta);
  }
  // ventana por minuto
  if (lim.rpm !== Infinity) {
    for (;;) {
      const t = Date.now();
      while (e.ventana.length && t - e.ventana[0] > 60_000) e.ventana.shift();
      if (e.ventana.length < lim.rpm) break;
      const falta = 60_000 - (t - e.ventana[0]) + 100;
      await dormir(falta);
    }
  }
  // ventana por hora
  if (lim.rph !== Infinity) {
    // se lleva la cuenta barriendo la misma lista y comparando contra 3600s
    const usoHora = e.ventana.filter((t) => Date.now() - t < 3600_000).length;
    if (usoHora >= lim.rph) {
      const falta = 3600_000 - (Date.now() - e.ventana[0]) + 100;
      await dormir(falta);
    }
  }
  // cupo diario
  const hoy = new Date().toISOString().slice(0, 10);
  if (e.diaFecha !== hoy) { e.diaFecha = hoy; e.diaUso = 0; }
  if (lim.rpd !== Infinity && e.diaUso >= lim.rpd) {
    // esperar al día siguiente
    const ms = new Date(hoy + 'T00:00:00Z').getTime() + 86_400_000 - Date.now();
    await dormir(Math.min(ms, 3600_000));
    return esperaCupo(cat);
  }
}

function registrarUso(cat) {
  const e = base(cat);
  const lim = LIMITES[cat];
  if (lim.rpm !== Infinity) e.ventana.push(Date.now());
  e.diaUso++;
}

/* El número de strike mejora el cooldown (timeout progresivo oficial). */
function aplicarCooldown(cat) {
  const e = base(cat);
  e.strikeN = Math.min(e.strikeN + 1, COOLDOWNS_MS.length);
  e.cooldownHasta = Date.now() + COOLDOWNS_MS[e.strikeN - 1];
  console.warn(`[argos-limites] strike ${e.strikeN} en ${cat}: cooldown ${(COOLDOWNS_MS[e.strikeN - 1] / 60_000)} min`);
}

/* ─────────────────── Anti-scraping secuencial ─────────────────── */
/** Fisher-Yates. Obligatoria antes de barrer DNIs: prohibidos los correlativos en ráfaga. */
function barajar(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** True si el último envio quedó demasiado pegado al anterior (>8 cercanos en 90s prohibido). */
const cercanosRecientes = [];

function registrarDni(dni) {
  const t = Date.now();
  cercanosRecientes.push({ dni: Number(dni), t });
  while (cercanosRecientes.length && t - cercanosRecientes[0].t > 90_000) cercanosRecientes.shift();
}

function demasiadosCercanos(dni, margen = 2) {
  const d = Number(dni);
  return cercanosRecientes.filter((x) => Math.abs(x.dni - d) <= margen).length >= 8;
}

/* ─────────────────── API pública ─────────────────── */

/**
 * Envoltorio genérico: hace la llamada respetando cupo. Si hay 429 (exceso):
 * aplica cooldown, espera y reintenta UNA sola vez; si vuelve a fallar, devuelve
 * la respuesta 429 (decisión del que llama, sin loops eternos).
 * fetchImpl: función (path, init) => { status, json } (inyectable para test).
 */
async function callArgos(cat, path, fetchImpl, init) {
  await esperaCupo(cat);
  let r = await fetchImpl(path, init);
  if (r?.status === 429) {                    // exceso: enfriamos, esperamos, UN retry
    aplicarCooldown(cat);
    await esperaCupo(cat);
    r = await fetchImpl(path, init);
  }
  if (r?.status === 200 || r?.status === 404) registrarUso(cat);  // 404 cuenta consultada, no es error nuestro
  return r;
}

/** GET /local/<dni> — categoría ILIMITADA, pero cumple anti-correlativos. */
async function consultarLocal(dni, fetchImpl, init) {
  if (demasiadosCercanos(dni)) {
    console.warn(`[argos-limites] ${dni}: demasiados DNIs cercanos en 90s — espero 91s`);
    await dormir(91_000);
  }
  const r = await callArgos('LOCAL', `/api/v1/local/${encodeURIComponent(dni)}`, fetchImpl, init);
  registrarDni(dni);
  return r;
}

const consultarRenaper = (dni, fetchImpl, init) => callArgos('RENAPER', `/api/v1/renaper/${encodeURIComponent(dni)}`, fetchImpl, init);
const consultarNosis = (dni, fetchImpl, init) => callArgos('NOSIS', `/api/v1/nosis/${encodeURIComponent(dni)}`, fetchImpl, init);

/* Export ESM (el resolver es "type": "module"). */
export { LIMITES, HUBS, barajar, consultarLocal, consultarRenaper, consultarNosis };
export const _interno = { esperaCupo, registrarUso, aplicarCooldown, demasiadosCercanos, estado, _tests_setCooldowns, COOLDOWNS_MS };

/* CLI de smoke test: node --input-type=module -e "import('./lib/argos-limites.js')" */
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('LIMITES:', JSON.stringify(LIMITES, null, 1));
  console.log('HUBS:', HUBS);
  const xs = barajar(Array.from({ length: 10 }, (_, i) => 20000000 + i * 3));
  console.log('barajar ejemplo:', xs.join(','));
}
