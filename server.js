import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { resolver, COBERTURA_POBLACIONAL } from './lib/resolver.js';
import * as argos from './lib/argos.js';
import * as nosis from './lib/nosis.js';
import * as informe from './lib/argos-informe.js';
import * as gordo from './lib/gordo.js';
import * as persona from './lib/persona.js';
import * as renaper from './lib/renaper.js';
import * as padron from './lib/padron.js';
import * as vehiculos from './lib/vehiculos.js';
import { renderizar } from './lib/informe.js';
import { lineasCartera } from './lib/cartera.js';
import { consultarBcra, bcraCaido } from './lib/fuentes.js';
import { consultarSituacion } from './lib/bcra-situacion.js';
import { dv as dvCuil } from './lib/validar.js';
import { fichaDetalle } from './lib/ficha.js';
import { calcular as calcularCobertura } from './lib/cobertura.js';
import { armarBloque, generarLote, parsearCards, seleccionarTitulares, SEPARADOR } from './lib/lote.js';
import * as auth from './lib/auth.js';
import * as wallet from './lib/wallet.js';
import * as vendedores from './lib/vendedores.js';
import * as recargas from './lib/recargas.js';
import * as catalogo from './lib/catalogo.js';
import * as vinculacion from './lib/vinculacion.js';
import * as notificaciones from './lib/notificaciones.js';
import * as reclamos from './lib/reclamos.js';
import * as precios from './lib/precios.js';
import * as metricas from './lib/metricas.js';
import * as checker from './lib/checker.js';
import * as pedido from './lib/pedido.js';
import * as pedidos from './lib/pedidos.js';
import * as operacion from './lib/operacion.js';
import {
  validar,
  login as loginSchema, segundoFactor as segundoFactorSchema, registro as registroSchema,
  ccAnalizar as ccAnalizarSchema, ccConfirmar as ccConfirmarSchema, panelComprar as panelComprarSchema,
  catalogoReservar as catalogoReservarSchema, catalogoPagar as catalogoPagarSchema,
  catalogoChk as catalogoChkSchema, catalogoCancelar as catalogoCancelarSchema,
  admin as adminSchema,
} from './lib/validacion.js';

const ejecutar = promisify(execFile);
const RAIZ = import.meta.dirname;
/* En el VPS /opt/resolver no es un repo git: sin esto cada llamada a /health
 * escupia "fatal: not a git repository" a stderr y llenaba server.log. */
const GIT_OPTS = { cwd: RAIZ, stdio: ['ignore', 'pipe', 'ignore'] };
let COMMIT = '';
try { COMMIT = execFileSync('git', ['rev-parse', '--short', 'HEAD'], GIT_OPTS).toString().trim(); } catch (_) {}
function sucio() {
  try { return execFileSync('git', ['status', '--porcelain'], GIT_OPTS).toString().trim() !== ''; }
  catch (_) { return null; }
}

const VERSION = '1.0.0';
const PUERTO = Number(process.env.PORT || 3001);
/* Solo loopback: el acceso público entra por el Worker -> ngrok. */
const HOST = process.env.HOST || '127.0.0.1';
const DATASETTE_URL = process.env.DATASETTE_URL || 'http://127.0.0.1:3003';
const RUTA_DB = process.env.RESOLVER_DB || path.join(import.meta.dirname, 'datos', 'padron.db');
const RUTA_LOG = path.join(import.meta.dirname, 'datos', 'server.log');
/* Sin RESOLVER_TOKEN no se arranca: sin credenciales no se consulta nada. */
const TOKEN = process.env.RESOLVER_TOKEN || '';
if (!TOKEN) {
  console.error('ERROR: falta RESOLVER_TOKEN (datos/server.env). El server no arranca sin credenciales.');
  process.exit(1);
}

/* El padrón (personas) es OPCIONAL: el panel/stock funcionan con stock.db solo.
 * Si el archivo no está o no tiene la tabla, el server arranca igual y las
 * rutas que lo usan (/lote, /titulares, /texto, /ficha, /informe) avisan. */
let db = null;
let padronOk = false;
function abrirPadron() {
  if (db) return db;
  try {
    db = new DatabaseSync(RUTA_DB);
    db.exec('PRAGMA busy_timeout = 5000');
    padronOk = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personas'").get());
  } catch (e) {
    console.warn('AVISO: sin padrón (' + RUTA_DB + '): ' + String(e?.message || e));
    db = null;
    padronOk = false;
  }
  return db;
}
function padronON(res, extra = '') {
  if (abrirPadron() && padronOk) return true;
  res.status(503).type('text/plain').send('Sin padrón en este host (RESOLVER_DB). ' + extra + '\n');
  return false;
}
const app = express();
app.disable('x-powered-by');
/* Detras de ngrok/Worker el protocolo y la IP real llegan por headers. */
app.set('trust proxy', 1);
/* Cabeceras seguras. CSP: se permite el <style> inline del panel y los data:
 * URIs de Tabler; no hay scripts inline (todo es /panel/app.js y vendor/).
 * Se desactiva upgrade-insecure-requests para que funcione en http local. */
const helmetMiddleware = helmet({
  contentSecurityPolicy: {
    directives: { 'upgrade-insecure-requests': null },
  },
});
app.use((req, res, next) => {
  /* Datasette trae su propio HTML/JS inline: no le aplicamos el CSP del panel. */
  if (req.path === '/datasette' || req.path.startsWith('/datasette/')) return next();
  return helmetMiddleware(req, res, next);
});
/* Compresión global (gzip/br según Accept-Encoding). */
app.use(compression());
/* Rate limit: alto para el panel (se refresca cada 20 s), estricto en auth.
 * La IP real llega en X-Forwarded-For puesta por el Worker (cf-connecting-ip). */
const panelLimit = rateLimit({
  windowMs: 5 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'demasiadas peticiones' },
  /* XFF la controla el Worker (cf-connecting-ip); se silencia el warning. */
  validate: { trustProxy: false },
});
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'demasiados intentos' },
  validate: { trustProxy: false },
});
app.use('/panel', panelLimit);
app.use('/api/auth/login', authLimit);
app.use('/api/auth/2fa', authLimit);
app.use('/api/registro', authLimit);
/* Rate limit propio por API key (no por IP). Los tokens de servicio no cuentan. */
const usoApiTokens = new Map();
function limitarApiToken(req, res, next) {
  const header = String(req.get('authorization') || '');
  const raw = req.get('x-api-token') || (header.startsWith('Bearer ') ? header.slice(7).trim() : '');
  if (!raw || raw === TOKEN) return next();
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  const ahora = Date.now();
  let e = usoApiTokens.get(hash);
  if (!e || ahora - e.inicio >= 60000) { e = { inicio: ahora, n: 0 }; usoApiTokens.set(hash, e); }
  e.n += 1;
  if (usoApiTokens.size > 1000) {
    for (const [k, v] of usoApiTokens) if (ahora - v.inicio >= 60000) usoApiTokens.delete(k);
  }
  res.setHeader('RateLimit-Policy', '60;w=60');
  res.setHeader('RateLimit', 'limit=60, remaining=' + Math.max(0, 60 - e.n) + ', reset=60');
  if (e.n > 60) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'rate_limit_token' }); }
  next();
}
app.use(limitarApiToken);
auth.migrar();
wallet.migrar();
vendedores.migrar();
recargas.migrar();
catalogo.migrar();
vinculacion.migrar();
notificaciones.migrar();
reclamos.migrar();
precios.migrar();
checker.migrar();
pedidos.migrar();

/* ------------------------- auth de solo lectura ------------------------- */
function igualSeguro(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function autorizado(req) {
  const header = req.get('authorization') || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const query = typeof req.query.token === 'string' ? req.query.token : '';
  return Boolean((bearer && igualSeguro(bearer, TOKEN)) || (query && igualSeguro(query, TOKEN)));
}

function soloLectura(req, res, next) {
  if (autorizado(req)) return next();
  res.status(401).json({
    error: 'no autorizado',
    detalle: 'usar Authorization: Bearer <token> o ?token=<token>',
  });
}

/* --------------------------- sesiones y roles --------------------------- */
const COOKIE_SESION = 'resolver_sesion';
const COOKIE_PRE = 'resolver_precsrf';

function cookies(req) {
  const out = {};
  const raw = req.get('cookie') || '';
  for (const parte of raw.split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    out[parte.slice(0, i).trim()] = decodeURIComponent(parte.slice(i + 1).trim());
  }
  return out;
}

function esHttps(req) {
  const p = String(req.get('x-forwarded-proto') || req.protocol || '').split(',')[0].trim();
  return p === 'https' || req.secure === true;
}

function ponerCookie(req, res, nombre, valor, { httpOnly = true, maxAge = null, path: ruta = '/' } = {}) {
  let c = nombre + '=' + encodeURIComponent(valor) + '; Path=' + ruta + '; SameSite=Lax';
  if (httpOnly) c += '; HttpOnly';
  if (maxAge != null) c += '; Max-Age=' + Math.max(0, Math.floor(maxAge));
  if (esHttps(req)) c += '; Secure';
  const previo = res.getHeader('Set-Cookie');
  const lista = previo == null ? [] : (Array.isArray(previo) ? previo.slice() : [String(previo)]);
  lista.push(c);
  res.setHeader('Set-Cookie', lista);
}

function borrarCookie(req, res, nombre) {
  ponerCookie(req, res, nombre, '', { maxAge: 0 });
}

/** Servicio (token) o sesion de usuario. El token conserva acceso total. */
function contexto(req) {
  if (autorizado(req)) {
    return {
      tipo: 'servicio', rol: 'admin', token: null,
      usuario: { id: 0, usuario: 'servicio', nombre: 'servicio', rol: 'admin' },
      sesion: null,
    };
  }
  const apiToken = req.get('x-api-token')
    || (String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim())
    || (typeof req.query.api_token === 'string' ? req.query.api_token : '');
  if (apiToken && apiToken !== process.env.RESOLVER_TOKEN) {
    const u = auth.usuarioPorApiToken(apiToken, req.ip);
    if (u) {
      return { tipo: 'api', rol: u.rol, usuario: auth.publico(u), crudo: u, sesion: null, token: null };
    }
  }
  const token = cookies(req)[COOKIE_SESION];
  if (!token) return null;
  const ctx = auth.sesionDeToken(token);
  if (!ctx) return null;
  return {
    tipo: 'sesion', token, rol: ctx.usuario.rol,
    usuario: auth.publico(ctx.usuario),
    crudo: ctx.usuario, sesion: ctx.sesion,
  };
}

function debeConfigurar2fa(ctx) {
  /* TOTP desactivado en el flujo de login: no se exige configurarlo. */
  return false;
}

/** Exige sesion autenticada (aunque este pendiente el 2FA). */
function soloSesion(req, res, next) {
  const ctx = contexto(req);
  if (!ctx) return res.status(401).json({ error: 'no autorizado', login: '/login' });
  if (ctx.tipo !== 'sesion') return res.status(403).json({ error: 'requiere_sesion' });
  req.auth = ctx;
  next();
}

/** Exige sesion completa (2FA resuelto) y, si se pasan roles, uno de ellos. */
function acceso(roles = null) {
  return (req, res, next) => {
    const ctx = contexto(req);
    if (!ctx) {
      if (req.method === 'GET' && req.accepts('html')) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
      return res.status(401).json({ error: 'no autorizado', login: '/login' });
    }
    if (ctx.tipo === 'sesion' && ctx.sesion.paso2fa) {
      return res.status(401).json({ error: '2fa_pendiente' });
    }
    if (debeConfigurar2fa(ctx)) {
      return res.status(403).json({ error: '2fa_requerido', detalle: 'Activá el 2FA para continuar.' });
    }
    if (roles && !roles.includes(ctx.rol)) {
      return res.status(403).json({ error: 'sin permiso', rol: ctx.rol });
    }
    /* API keys: scopes. Un token viejo sin scopes conserva acceso completo. */
    if (ctx.tipo === 'api') {
      const sc = ctx.crudo && Array.isArray(ctx.crudo.api_scopes) ? ctx.crudo.api_scopes : [];
      if (sc.length) {
        const ruta = req.path;
        const metodo = req.method;
        let need = null;
        if (ruta.startsWith('/api/admin')) need = metodo === 'GET' ? 'admin:read' : 'admin:write';
        else if (ruta.startsWith('/api/catalogo')) {
          if (metodo === 'GET') need = 'catalogo:read';
          else if (ruta.includes('/reservar')) need = 'catalogo:reserve';
          else if (ruta.includes('/pagar')) need = 'catalogo:pay';
          else need = 'catalogo:read';
        } else if (ruta.startsWith('/api/wallet')) need = 'wallet:read';
        else if (ruta.startsWith('/api/pedidos')) need = metodo === 'GET' ? 'pedidos:read' : 'pedidos:write';
        if (need && !sc.includes(need)) {
          return res.status(403).json({ error: 'scope_requerido', scope: need });
        }
      }
    }
    req.auth = ctx;
    next();
  };
}

/** CSRF: obligatorio en POST con sesion. El token de servicio queda exento. */
function csrf(req, res, next) {
  const ctx = req.auth || contexto(req);
  if (!ctx) return res.status(401).json({ error: 'no autorizado' });
  if (ctx.tipo === 'servicio') return next();
  const enviado = req.get('x-csrf-token')
    || (req.body && req.body._csrf)
    || (typeof req.query._csrf === 'string' ? req.query._csrf : '');
  if (!enviado || !auth.igualSeguro(enviado, ctx.sesion && ctx.sesion.csrf)) {
    return res.status(403).json({ error: 'csrf' });
  }
  next();
}

/* Mide la respuesta, publica X-Ms y registra en datos/server.log si supera 100 ms. */
function medirTiempo(req, res, next) {
  const inicio = process.hrtime.bigint();
  const enviarOriginal = res.send.bind(res);

  res.send = (cuerpo) => {
    const ms = Number(process.hrtime.bigint() - inicio) / 1e6;
    res.set('X-Ms', ms.toFixed(1));
    if (ms > 100) {
      const linea = `${new Date().toISOString()} ${req.method} ${req.path} ${ms.toFixed(1)}ms status=${res.statusCode}\n`;
      try { fs.appendFileSync(RUTA_LOG, linea); } catch (_) {}
    }
    return enviarOriginal(cuerpo);
  };

  next();
}

/* ------------------------------ helpers ------------------------------- */
function contarPersonas() {
  if (!abrirPadron()) return 0;
  try { return db.prepare('SELECT COUNT(*) n FROM personas').get().n; } catch (_) { return 0; }
}


/* DNI real al azar del padron (sin traer 5M filas). */
function dniAlAzar() {
  if (!abrirPadron()) return null;
  try {
    const n = contarPersonas();
    if (!n) return null;
    /* OFFSET sobre 5,6M filas es lento: se salta por rowid y se toma la primera fila util. */
    const salto = Math.floor(Math.random() * n);
    const r = db.prepare('SELECT dni FROM personas WHERE rowid >= ? LIMIT 1').get(salto);
    return r && r.dni ? String(r.dni).padStart(8, '0') : null;
  } catch (_) { return null; }
}

function fichaTexto(r) {
  const L = [];
  L.push('TITULAR ' + (r.apellido || '') + ' ' + (r.nombre || ''));
  L.push('DNI ' + r.dni);
  L.push('NRO TRAMITE ' + (r.nroTramite || '-'));
  L.push('FECHA NAC ' + (r.fechaNac || '-') + (r.edad ? ' (' + r.edad + ' anios)' : ''));
  L.push('CUIL ' + (r.cuit || '-'));
  L.push('SEXO ' + (r.sexo || '-') + (r.sexoFuente ? ' (' + r.sexoFuente + ')' : ''));
  L.push('MAIL ' + (r.mail || '-'));
  L.push('TELEFONO ' + (r.telefono || '-'));
  L.push('DIRECCION ' + (r.direccion || '-'));
  L.push('CIUDAD ' + (r.ciudad || '-'));
  L.push('PROVINCIA ' + (r.provincia || '-'));
  L.push('CP ' + (r.cpostal || '-'));
  L.push('FALLECIDO ' + (r.fallecido ? 'SI' : 'NO') + (r.infoFallecimiento ? ' - ' + r.infoFallecimiento : ''));
  if (r.emision) L.push('DOC EMISION ' + r.emision);
  if (r.vencimiento) L.push('DOC VENCIM. ' + r.vencimiento);
  if (r.ejemplar) L.push('EJEMPLAR ' + r.ejemplar);
  if (r.idCiudadano) L.push('ID CIUDADANO ' + r.idCiudadano);
  if (r.signo) L.push('SIGNO ' + r.signo);
  if (r.barrio) L.push('BARRIO ' + r.barrio);
  L.push('FUENTE ' + String(r.fuente || '-').replace(/^ARGOS_/, ''));
  if (r.domicilios && r.domicilios.length) L.push('DOMICILIOS HIST. ' + r.domicilios.join(' | '));
  if (r.familia && r.familia.length) {
    L.push('FAMILIA:');
    for (const f of r.familia) L.push('  - ' + (f.nombre || '') + ' DNI ' + (f.dni || '-') + (f.edad ? '(' + f.edad + ')' : '') + (f.parentesco ? '[' + f.parentesco + ']' : ''));
  }
  return L.join('\n');
}
function contarTabla(tabla) {
  if (!abrirPadron()) return 0;
  try {
    return db.prepare(`SELECT COUNT(*) n FROM "${tabla}"`).get().n;
  } catch (_) {
    return 0;
  }
}

/* Tablas internas de Litestream (creadas en stock.db). No forman parte del
 * contrato público de /stats, pero se informan aparte para que sean conocidas. */
const TABLAS_INTERNAS = ['_litestream_lock', '_litestream_seq'];

function tablas() {
  try {
    abrirPadron();
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      .map((r) => r.name)
      .filter((n) => !TABLAS_INTERNAS.includes(n));
  } catch (_) {
    return [];
  }
}

function tablasInternas() {
  try {
    return sBase().prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      .map((r) => r.name)
      .filter((n) => TABLAS_INTERNAS.includes(n));
  } catch (_) {
    return [];
  }
}

/* ------------------------- endpoints existentes ------------------------- */
app.get('/texto/:dni', soloLectura, async (q, s) => {
  if (!padronON(s, 'Probá /health.')) return;
  const r = resolver(db, q.params.dni);
  const f = (r.encontrado && q.query.offline !== '1') ? await consultarBcra(r.cuit) : null;
  s.type('text/plain').send(renderizar(r, f));
});

app.get('/persona/:dni', soloLectura, async (q, s) => {
  if (!padronON(s)) return;
  const r = resolver(db, q.params.dni);
  const f = r.encontrado ? await consultarBcra(r.cuit) : null;
  s.status(r.encontrado ? 200 : 404).json({ ...r, fuentes: f });
});

/* ------------------- endpoints nuevos de SOLO LECTURA ------------------- */

/* -------------------------------- ARGOS -------------------------------- */
/* CUIL: valida un CUIL o resuelve el real de un DNI. Todo local. */
function cuilDv(base10) {
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let suma = 0;
  for (let k = 0; k < 10; k++) suma += Number(base10[k]) * pesos[k];
  const resto = suma % 11;
  return resto === 0 ? 0 : 11 - resto;
}

app.get('/cuit/:valor', soloLectura, (q, s) => {
  const v = String(q.params.valor || "").replace(/\\D/g, "");
  const db = abrirPadron();
  const fila = (sql, arg) => { try { return db.prepare(sql).get(arg); } catch (_) { return null; } };
  const nombre = (f) => (f ? [f.apellido, f.nombre].filter(Boolean).join(" ") : null);
  if (v.length >= 11) {
    const c = v.slice(-11);
    const ok = cuilDv(c.slice(0, 10)) === Number(c[10]);
    const f = fila("SELECT dni, apellido, nombre FROM personas WHERE cuit = ? LIMIT 1", c);
    return s.json({ cuil: c, valido: ok, dni: (f && f.dni) || null, nombre: nombre(f), fuente: "LOCAL" });
  }
  if (v.length < 6) return s.status(400).json({ error: "uso: /cuit dni o cuit" });
  const d = v.padStart(8, "0").slice(-8);
  const f = fila("SELECT cuit, apellido, nombre FROM personas WHERE dni = ? LIMIT 1", d);
  if (f && f.cuit) return s.json({ cuil: String(f.cuit), valido: true, dni: d, nombre: nombre(f), fuente: "PADRON" });
  const out = [];
  for (const p of [20, 27, 24, 23]) { const b = p + d; const dv = cuilDv(b); if (dv !== 10) out.push(b + dv); }
  s.json({ cuil: null, candidatos: out, dni: d, fuente: "CALCULADO" });
});

app.get('/argos/health', soloLectura, async (q, s) => {
  try { s.json(await argos.health()); } catch (e) { s.status(500).json({ ok: false, error: String(e?.message || e) }); }
});

app.get('/argos/stats', soloLectura, (q, s) => s.json(argos.stats()));
app.get('/argos/limites', soloLectura, (q, s) => s.json(argos.limites()));

app.get('/argos/cache/:dni', soloLectura, (q, s) => {
  const r = argos.cacheDeDni(q.params.dni);
  s.status(r ? 200 : 404).json(r || { fuente: 'AUSENTE', motivo: 'sin cache' });
});

app.get('/argos/local/:dni', soloLectura, async (q, s) => {
  const d = argos.normalizarDni(q.params.dni);
  if (!d) return s.status(400).json({ fuente: 'AUSENTE', motivo: 'dni invalido' });
  const cr = await gordo.crudo(d);
  if (cr) return s.json(gordo.soloLocal(cr, d));
  const r = await argos.datos('local', d, { forzar: true });
  s.status(r && r.fuente !== 'AUSENTE' ? 200 : 404).json(r);
});

app.get('/argos/renaper/:dni', soloLectura, async (q, s) => {
  const d = argos.normalizarDni(q.params.dni);
  if (!d) return s.status(400).json({ fuente: 'AUSENTE', motivo: 'dni invalido' });
  const cr = await gordo.crudo(d);
  if (cr) return s.json(gordo.soloRenaper(cr, d));
  const r = await argos.datos('renaper', d, { forzar: true });
  s.status(r && r.fuente !== 'AUSENTE' ? 200 : 404).json(r);
});


app.get('/argos/prewarm', soloLectura, async (q, s) => {
  const dnis = String(q.query.dnis || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 40);
  const res = [];
  for (const d of dnis) {
    const r = await persona.argosDe(d, { forzar: true });
    res.push({ dni: d, fuente: r.fuente || null, nombre: r.nombreCompleto || null });
  }
  s.json({ ok: true, pedidos: dnis.length, res });
});


/* /random es solo local: DNI al azar del padron, sin tocar ARGOS. */
app.get('/random', soloLectura, (q, s) => {
  const n = Math.min(Math.max(Number(q.query.n) || 1, 1), 10);
  const db = abrirPadron();
  const st = db.prepare("SELECT dni, apellido, nombre FROM personas WHERE dni = ? LIMIT 1");
  const res = [];
  for (let i = 0; i < n; i++) {
    const d = dniAlAzar();
    if (!d) break;
    const f = st.get(d);
    res.push({ dni: d, nombreCompleto: f ? [f.apellido, f.nombre].filter(Boolean).join(" ") : null, fuente: "PADRON" });
  }
  s.json({ ok: true, pedidos: n, res });
});

app.get('/ficha-random', soloLectura, async (q, s) => {
  const n = Math.min(Math.max(Number(q.query.n) || 1, 1), 5);
  const bloques = [];
  for (let i = 0; i < n; i ++) {
    const d = dniAlAzar();
    if (!d) break;
    const r = await persona.argosDe(d, { forzar: true });
    bloques.push(r && r.fuente && r.fuente !== 'AUSENTE' ? fichaTexto(r) : 'DNI ' + d + ' - AUSENTE (' + ((r && r.motivo) || 'sin datos') + ')');
  }
  s.type('text/plain').send(bloques.join('\n' + '='.repeat(50) + '\n') + '\n');
});

app.get('/ficha-argos/:dni', soloLectura, async (q, s) => {
  const r = await persona.argosDe(q.params.dni, { forzar: q.query.forzar === '1' });
  if (!r || !r.fuente || r.fuente === 'AUSENTE') return s.status(404).type('text/plain').send('AUSENTE - ' + ((r && r.motivo) || 'sin datos'));
  s.type('text/plain').send(fichaTexto(r) + '\n');
});

app.get('/argos/:dni', soloLectura, async (q, s) => {
  const dni = q.params.dni;
  const local = persona.real(dni) || {};
  /* El padron es local y real: siempre aporta identidad. */
  let padron = null;
  try { padron = abrirPadron().prepare("SELECT apellido, nombre FROM personas WHERE dni = ? LIMIT 1").get(dni); } catch (e) { padron = null; console.warn("padron argos: " + e.message); }
  const conLocal = (r) => {
    const out = { ...local, ...(padron || {}), ...(r || {}) };
    if (!out.nombreCompleto) out.nombreCompleto = [out.apellido, out.nombre].filter(Boolean).join(" ") || null;
    if (!out.fuente || out.fuente === "AUSENTE") out.fuente = out.nombreCompleto ? (padron ? "PADRON" : "LOCAL") : "AUSENTE";
    return out;
  };
  try {
    if (q.query.forzar === "1") return s.json(await persona.argosDe(dni, { forzar: true }));
    const cache = persona.cacheArgos(dni);
    if (cache && cache.fuente && cache.fuente !== "AUSENTE") return s.json(cache);
    /* Sin cache: no se espera mas de 2,5 s; si no llega se sirve lo local y el pedido sigue en segundo plano. */
    const r = await Promise.race([persona.argosDe(dni, {}), new Promise((ok) => setTimeout(() => ok(null), 2500))]);
    if (!r) persona.argosDe(dni, {}).catch(() => {});
    s.json(conLocal(r));
  } catch (e) { s.json(conLocal(null)); }
});

app.get('/nosis-argos/:dni', soloLectura, async (q, s) => {
  try {
    const r = await argos.nosisPdf(q.params.dni);
    if (!r.archivo) return s.status(404).json(r);
    s.sendFile(r.archivo);
  } catch (e) { s.status(500).json({ fuente: 'AUSENTE', motivo: String(e?.message || e) }); }
});

/* /health público (healthchecks de host); si viene token, responde igual. */
app.get('/health', (q, s) => {
  try {
    s.json({ ok: true, version: VERSION, padron: Boolean(abrirPadron() && padronOk), personas: contarPersonas(), commit: COMMIT, sucio: sucio() });
  } catch (e) {
    s.status(500).json({ ok: false, version: VERSION, error: String(e?.message || e) });
  }
});

app.get('/ficha/:dni', soloLectura, async (q, s) => {
  try {
    const genero = String(q.query.genero || 'M');
    const red = q.query.red === '1';
    const { texto } = await fichaDetalle(q.params.dni, { genero, red });
    s.type('text/plain').send(texto + '\n');
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

app.get('/lote', medirTiempo, soloLectura, (q, s) => {
  try {
    if (q.query.cards === undefined || String(q.query.cards).trim() === '') {
      return s.status(400).type('text/plain').send('ERROR: falta cards\n');
    }
    if (!padronON(s, 'El lote necesita el padrón.')) return;

    const lista = parsearCards(q.query.cards);
    const desde = Number.parseInt(q.query.desde, 10);
    const saltar = Number.parseInt(q.query.saltar, 10);
    const titulares = seleccionarTitulares(db, {
      cantidad: lista.length,
      saltar: Number.isFinite(saltar) && saltar >= 0 ? saltar : 0,
    });

    const texto = generarLote(lista, {
      desde: Number.isFinite(desde) ? desde : 1,
      titulares,
    });
    s.type('text/plain').send(texto ? texto + '\n' : '');
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

app.get('/titulares', medirTiempo, soloLectura, (q, s) => {
  try {
    if (!padronON(s, 'Titulares necesita el padrón.')) return;
    const n = Number.parseInt(q.query.n, 10);
    const saltar = Number.parseInt(q.query.saltar, 10);
    const titulares = seleccionarTitulares(db, {
      cantidad: Number.isFinite(n) && n >= 0 ? n : 10,
      saltar: Number.isFinite(saltar) && saltar >= 0 ? saltar : 0,
    });

    const texto = titulares.map((t) => armarBloque(t, null, null)).join(SEPARADOR);
    s.type('text/plain').send(texto ? texto + '\n' : '');
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

app.get('/stats', soloLectura, (q, s) => {
  try {
    const personas = contarPersonas();
    const ambiguos = (() => { try { return db.prepare(
      'SELECT COUNT(*) n FROM (SELECT dni FROM personas GROUP BY dni HAVING COUNT(*) > 1)'
    ).get().n; } catch (_) { return 0; } })();
    const cob = calcularCobertura();
    s.json({
      personas,
      ambiguos,
      cobertura: {
        tabla: cob.tabla,
        electores: cob.electores,
        coberturaPct: cob.coberturaPct,
        calculado: cob.calculado,
      },
      tablas: tablas(),
      tablas_internas: tablasInternas(),
      filas: {
        personas,
        cne: contarTabla('cne'),
        cne_intentos: contarTabla('cne_intentos'),
        renaper: contarTabla('renaper'),
        renaper_intentos: contarTabla('renaper_intentos'),
        fuentes_personas: contarTabla('fuentes_personas'),
      },
    });
  } catch (e) {
    s.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/informe/:dni', soloLectura, async (q, s) => {
  try {
    const r = resolver(db, q.params.dni);
    const offline = q.query.offline === '1';
    const f = (r.encontrado && !offline) ? await consultarBcra(r.cuit) : null;
    s.type('text/plain').send(renderizar(r, f));
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* GET /scoring/:dni -> pelado: scoring BCRA + situacion impositiva.
   GET /completo/:dni -> lo mismo + identidad completa + familia.
   El scoring sale de BCRA usando el CUIL que devuelve ARGOS (sirve aunque el
   DNI no figure en el padron). Lo impositivo sale del padron, solo si figura. */
const SIT_BCRA = { 0: '0 - sin situacion informada', 1: '1 - normal', 2: '2 - riesgo bajo', 3: '3 - con problemas', 4: '4 - alto riesgo', 5: '5 - irrecuperable', 6: '6 - irrecup. disp. tecnica' };
/* Semaforo crediticio: verde se opera, amarillo se duda, rojo no se usa.
   1-2 verde (paga), 3-4 amarillo (atrasos serios), 5-6 rojo (perdido). */
const SIT_EMOJI = { 1: '\u{1F7E9}', 2: '\u{1F7E9}', 3: '\u{1F7E8}', 4: '\u{1F7E5}', 5: '\u{1F7E5}', 6: '\u{1F7E5}' };
const semaforo = (situacion) => SIT_EMOJI[String(situacion).charAt(0)] || '\u{2B1C}';
/* Veredicto de una linea para leer de un golpe: EN REGLA se opera, OJO se duda. */
/* Directriz del titular (2026-12-14): 0-2 EN REGLA, 3 OJO, 4-5 NO USABLE, 6
 * NO USABLE. El 4 era amarillo y ahora es rojo: situacion 4 ya es alto riesgo. */
const SIT_VEREDICTO = { 1: 'EN REGLA', 2: 'EN REGLA', 3: 'OJO', 4: 'NO USABLE', 5: 'NO USABLE', 6: 'NO USABLE' };
/* Codigos del padron AFIP. Son letras sueltas: sin traducir no dicen nada.
 * Los valores salen de contar la tabla real (personas, 5.6M): IVA AC=activo
 * (el normal), EX=exento, NI=no inscripto, NA=no alcanzado. Monotributo trae
 * la CATEGORIA (A..K) o NI. Ganancias AC=inscripto. Se muestran solo los que
 * aportan: "IVA activo" y "no inscripto en ganancias" es informacion; el resto
 * de los NI es ruido. */
const IVA_TXT = { AC: 'inscripto (activo)', EX: 'EXENTO', NI: 'no inscripto', NA: 'no alcanzado' };
const GAN_TXT = { AC: 'inscripto', NI: 'no inscripto' };
const ACTIVIDAD_TXT = { '00': 'sin actividad declarada', '08': 'relacion de dependencia', '10': 'autonomo / monotributo', '11': 'otras' };

const veredicto = (situacion) => {
  const d = String(situacion).charAt(0);
  return SIT_VEREDICTO[d] ? semaforo(d) + ' ' + SIT_VEREDICTO[d] : null;
};
/* NOSIS trae la situacion como numero ("5") o como texto ("Sin deudas
   encontradas"). Se normaliza a un grado 1-6 para el semaforo y el veredicto. */
const esperadoDeNosis = (v) => {
  const t = String(v || '').trim();
  if (/^[1-6]\b/.test(t)) return Number(t.charAt(0));
  if (/sin deudas|no registramos deudas|normal/i.test(t)) return 1;
  return null;
};
/* Cuanto espera /scoring al informe NOSIS antes de rendirse. El informe tarda
 * ~45s, asi que un tope alto NO lo consigue igual: solo hace esperar mas al
 * usuario para comerse el mismo gris. 6s es el punto donde ya se cobro todo lo
 * que se podia cobrar: ARGOS (~2s) y NOSIS-CUIL (~1-4s) ya corrieron, y el
 * informe que este en cola desde antes (por /informe o por otra consulta) ya
 * tuvo tiempo de llegar. */
/* Cuanto se espera a ARGOS antes de seguir sin el. Con ARGOS sano responde en
 * 1-3s; en rate limit sostenido se clava en ~8s y ahi el BCRA ya alcanza para
 * el CUIL (se deriva del DNI) y para el veredicto. Si ARGOS no llega, el
 * refresh queda corriendo igual y la proxima consulta lo encuentra cacheado. */
const TOPE_ARGOS_MS = Number(process.env.SCORING_TOPE_ARGOS_MS || 4000);
/* NOSIS tarda 45-90s (medido 91s), asi que "~45s" era una mentira util a
 * medias. Un solo texto para los tres lugares que antes repetian el numero. */
const ESPERA_NOSIS = 'NOSIS todavia no respondio (tarda 1-2 min). Volve a consultar en un rato.';
/* El dueño pidió el scoring SIEMPRE con NOSIS completo: esperar el informe en vez
 * de responder corto y mandar al usuario a reintentar. El informe tarda 45-120s
 * medidos, asi que el tope interior va holgado (4 min) y RODEA el race: si
 * NOSIS da lata, el corte cae aca y no en el usuario. */
const TOPE_INFORME_MS = Number(process.env.SCORING_TOPE_INFORME_MS || 240000);
/* Tope para NOSIS dentro de /scoring (ver armarScoring). */
const NOSIS_TOPE_MS = Number(process.env.SCORING_NOSIS_TOPE_MS || 4000);
const semaforoTxt = (v) => { const n = esperadoDeNosis(v); return n == null ? '\u{2B1C}' : semaforo(n); };
const SI_NO = (v) => (String(v || '').trim().toUpperCase() === 'S' ? 'SI' : String(v || '').trim().toUpperCase() === 'N' ? 'NO' : (v || 'NO INFORMADO'));
const normN = (x) => String(x || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
/* El informe NOSIS trae el CUIL real de la persona. Si ese CUIL esta entre los
 * que probamos contra el BCRA, el 404 del BCRA NO fue a ciegas: fue sobre el
 * CUIL correcto y el verde "sin historial" si esta respaldado. */
/* Texto del bloque NOSIS: si el proveedor ya dijo que no tiene informe, se
 * dice como dato; si no, es una demora real. */
const textoNosis = (dni) => (informe.sinInforme(dni)
  ? 'sin informe para este DNI (el proveedor no tiene datos)'
  : ESPERA_NOSIS);

const informeCuilProbado = (inf, probados) => {
  const c = String((inf && inf.cuil) || '').replace(/\D/g, '');
  return c.length === 11 && (probados || []).includes(c);
};

/* Ficha de un vehiculo por dominio, en texto plano para el bot.
 * El corte registral de DNRPA que sirve ARGOS llega hasta 2024-2025: si no hay
 * titulares se dice explicitamente, para no dejar la duda de si fallo. */
async function armarVehiculo(dom, forzar) {
  const d = await vehiculos.datosDeDominio(dom, { forzar });
  const L = [];
  L.push('DOMINIO ' + dom);
  if (d.fuente === 'AUSENTE') {
    /* Distinguir "no existe" de "no se pudo preguntar" es CRITICO: con ARGOS
     * castigado (rate limit) el dominio puede existir perfectamente, pero si el
     * mensaje dice "SIN DATOS" el usuario cree que la patente no esta cargada.
     * Medido: pasa en cuanto se consultan varios dominios seguidos. */
    if (/rate limit|progresivo|reintente|en espera/i.test(String(d.motivo || ''))) {
      L.push('PAUSADO: ARGOS nos esta frenando, no se pudo preguntar.');
      L.push('Esto NO significa que el dominio no exista: hay que reintentar');
      L.push('en unos minutos. Probar de nuevo con: /vehiculo ' + dom);
      return L.join('\n') + '\n';
    }
    L.push('SIN DATOS: la base del DNRPA no tiene ficha para este dominio.');
    L.push('');
    /* Medido 2026-11-18: la base tiene cobertura PARCIAL y sesgada. Los
     * dominios viejos (AAA000, AA000AA) y los AA0/AA1 aparecen, pero los AB/AC
     * dan 404 aunque existan. Y de los que aparecen, la mayoria solo trae
     * permisos de conducir, sin ficha de marca/modelo/titular. Decirlo evita
     * que el usuario concluya "el auto no existe". */
    L.push('OJO: la base esta INCOMPLETA. Hay dominios reales que todavia no');
    L.push('estan cargados (sobre todo los nuevos y los de seccionales que no');
    L.push('volcaron). Que no aparezca NO significa que el auto no exista.');
    L.push('Con la cedula o el titulo se completa la ficha a mano.');
    return L.join('\n') + '\n';
  }
  const v = d.vehiculo || {};
  /* Hay dominios (placas viejas o especiales) donde ARGOS solo tiene los
   * permisos y no la ficha del vehiculo. Si no hay NINGUN dato de marca/modelo/
   * anio, no se imprime el bloque VEHICULO en vez de decir NO INFORMADO 3 veces. */
  const hayFicha = !!(v.marca || v.modelo || v.anio || v.fabrica);
  if (hayFicha) {
    L.push('');
    L.push('=== VEHICULO ===');
    L.push('MARCA        ' + (v.marca || 'NO INFORMADO'));
    L.push('MODELO       ' + (v.modelo || 'NO INFORMADO'));
    if (v.fabrica) L.push('FABRICA      ' + v.fabrica);
    L.push('ANIO         ' + (v.anio || 'NO INFORMADO'));
    if (v.fecha_patentamiento) L.push('PATENTADO    ' + v.fecha_patentamiento);
    if (v.dominio_anterior) L.push('DOMINIO ANT. ' + v.dominio_anterior);
  } else {
    L.push('');
    L.push('=== VEHICULO ===');
    L.push('Sin ficha de marca/modelo cargada para este dominio.');
  }

  /* titulares_y_operaciones es la lista COMPLETA (con CUIT, domicilio y
   * provincia); titulares es un subconjunto que puede venir vacio. Se usa la
   * primera y se cae a la segunda. */
  const tit = (Array.isArray(d.titulares_y_operaciones) && d.titulares_y_operaciones.length)
    ? d.titulares_y_operaciones
    : (Array.isArray(d.titulares) ? d.titulares : []);
  L.push('');
  L.push('=== TITULARES (' + tit.length + ') ===');
  if (!tit.length) L.push('Sin operaciones registrales en el corte 2024-2025.');
  for (const t of tit) {
    L.push('');
    L.push('-' + (t.titular || 'TITULAR SIN NOMBRE'));
    const ids = [t.dni ? 'DNI ' + t.dni : '', t.cuit ? 'CUIT ' + t.cuit : ''].filter(Boolean).join('  ');
    if (ids) L.push('  ' + ids);
    if (t.porcentual) L.push('  TITULARIDAD: ' + t.porcentual);
    if (t.fecha_operacion) L.push('  OPERACION: ' + t.fecha_operacion);
    const domi = [t.domicilio, t.localidad, t.provincia].filter(Boolean).join(', ');
    if (domi) L.push('  DOMICILIO: ' + domi);
  }

  const per = Array.isArray(d.permisos_dnrpa) ? d.permisos_dnrpa : [];
  if (per.length) {
    L.push('');
    L.push('=== PERMISOS DE CONDUCIR (' + per.length + ') ===');
    for (const p of per) {
      L.push('');
      L.push('-' + (p.autorizados || 'AUTORIZADO SIN NOMBRE'));
      if (p.fecha_expedicion) L.push('  EXPEDIDO: ' + p.fecha_expedicion);
      if (p.escribano) L.push('  ESCRIBANO: ' + p.escribano);
      if (p.observaciones) L.push('  OBS: ' + p.observaciones);
      const dnis = Array.isArray(p.autorizados_dnis) ? p.autorizados_dnis : [];
      if (dnis.length) L.push('  DNI AUTORIZADOS: ' + dnis.join(', '));
    }
  }
  /* dnis_vinculados: todos los DNI que aparecen en el registro del dominio
   * (titulares + autorizados + historicos). Sirve para cruzar sin tener que
   * leer los blques de arriba. */
  const vinc = Array.isArray(d.dnis_vinculados) ? d.dnis_vinculados : [];
  if (vinc.length) {
    L.push('');
    L.push('=== DNI VINCULADOS (' + vinc.length + ') ===');
    L.push(vinc.join(', '));
  }

  L.push('');
  L.push('Fuente: DNRPA via ARGOS. Titularidad y permisos al corte 2024-2025.');
  return L.join('\n') + '\n';
}

/* Acepta DNI (7-8) o CUIL (11). El CUIL se valida por digito verificador y se
 * devuelve con el DNI ya extraido: quien ya tiene el CUIL no depende de
 * padron/RENAPER/NOSIS y el BCRA se consulta derecho sobre el numero correcto. */
function normalizarDoc(bruto) {
  const n = String(bruto || '').replace(/\D/g, '');
  if (n.length === 8 || n.length === 7) return { dni: n, cuil: null };
  if (n.length === 11) {
    const dvOk = dvCuil(n.slice(0, 10)) === Number(n.charAt(10));
    const dni = n.slice(2, 10);
    if (!dvOk) return { dni, cuil: null, error: 'CUIL invalido: el digito verificador no cierra (' + n + ')' };
    return { dni, cuil: n };
  }
  return { dni: '', cuil: null, error: 'DNI o CUIL invalido: ' + bruto };
}

/* opciones.soloOficial: /scoring oficial. No espera NOSIS (solo usa el informe
 * si ya esta cacheado) — el dato que manda es el registro del BCRA. */
async function armarScoring(dni, completo, cuilAportado, opciones = {}) {
  const F = (k, v) => k.padEnd(13) + (v == null || v === '' ? 'NO INFORMADO' : v);
  /* El informe NOSIS se ENCOLA ACA, lo primero de todo, para que corra en
   * paralelo mientras resolvemos ARGOS/NOSIS/BCRA. Antes se encolaba al final:
   * el informe arrancaba recien despues de ~3.5s de trabajo previo y encima el
   * ultimo tramo lo esperaba el usuario, asi que el tope SIEMPRE se agotaba y
   * se caia al gris teniendo el informe casi listo. Encolado temprano, cuando
   * llegamos a la rama del veredicto ya lleva varios segundos de ventaja. */
  const arranque = Date.now();
  const soloOficial = !!opciones.soloOficial;
  if (!soloOficial) informe.precalentar(dni);
  /* SIN forzar: con forzar se ignora el cache y se ESPERA el refresco contra
   * ARGOS, que tarda ~25s. El cache tiene TTL de 30 dias y cuando esta viejo
   * datosDeDni devuelve lo viejo al toque y refresca en background. */
  /* ARGOS puede tardar 25s cuando nos tiene en "Timeout progresivo", y con el
   * BCRA vivo no hay motivo para que el usuario espere eso: el CUIL se deriva
   * del DNI y el BCRA contesta por CUIL en ~1s. Se lo espera con tope y, si no
   * llega, se sigue sin el (el refresh queda corriendo y la proxima consulta
   * ya lo encuentra cacheado). TOPE_ARGOS_MS es holgado para el caso normal
   * (RENAPER responde en 1-3s) y corto para el caso bloqueado. */
  const topeArgos = new Promise((ok) => setTimeout(() => ok(null), TOPE_ARGOS_MS));
  /* ARGOS arranca YA y no se espera para disparar los pedidos al BCRA: el CUIL
   * del padron es local y esta primero. Esperarlo antes era sumarle su latencia
   * (0-4s) al scoring sin necesidad. */
  const argosP = persona.argosDe(dni, {}).catch(() => null);
  let a = {};
  let cuit = '';
  const L = [];
  /* El BCRA toma CUIL, no DNI. El CUIL que trae ARGOS no siempre es el que el
   * BCRA reconoce (ej. DNI 30498210: ARGOS dice 27..., pero tambien hay casos
   * donde el prefijo correcto es otro). Asi que probamos los prefijos validos
   * y nos quedamos con el unico que el BCRA acepta. Primero el de ARGOS, que es
   * el candidato mas probable; si ese no figura, el resto.
   * No adivinamos el sexo: la fuente de verdad es el BCRA. */
  let cuitProbado = false;
  let cuilFuente = null;
  let bcraProbado = null;
  const cuitsProbados = [];
  let reales = new Set();
  if (/^\d{7,8}$/.test(String(dni))) {
    const cands = [];
    /* PRIMERO el padron AFIP: es local (0-1ms), es dato oficial, y no depende
     * de ARGOS ni de NOSIS, que se bloquean por abuso. Medido: 96% de los DNIs
     * que el bot atiende estan en el padron y el BCRA acepta esos CUIL. Ademas
     * el padron dice el SEXO, y con el sexo el CUIL es UNO SOLO en vez de 5
     * prefijos a ciegas: eso es lo que convierte "probable" en "confirmado". */
    /* CUIL que aporto el usuario: es DATO, no derivacion. Va primero y no se
     * pisa con lo que devuelvan las fuentes (si el usuario lo tiene, manda). */
    const cuilProp = String(cuilAportado || '').replace(/\D/g, '');
    if (cuilProp.length === 11) { cands.push(cuilProp); cuit = cuilProp; cuilFuente = 'CUIL aportado'; }
    const cuilPadron = renaper.cuilDelPadron(dni);
    const genPadron = renaper.generoPorCuit(dni);
    if (cuilPadron) { cands.push(cuilPadron); if (!cuit) { cuit = cuilPadron; cuilFuente = 'PADRON AFIP'; } }
    /* Se dispara el BCRA con lo que ya es DATO (aportado + padron). Cada pedido
     * se guarda en `pedidos` y se espera al final, en orden de prioridad: asi
     * el que acierta llega mientras todavia resolvemos ARGOS. */
    const pedidos = new Map();
    const pedir = (p) => {
      if (!pedidos.has(p)) pedidos.set(p, consultarBcra(p).then((r) => ({ p, r })).catch(() => ({ p, r: null })));
    };
    for (const p of cands) pedir(p);
    /* ARGOS con tope, DESPUES de tener el BCRA en vuelo. */
    a = (await Promise.race([argosP, topeArgos])) || {};
    /* El CUIL de ARGOS (base local, campo cuit) es DATO y entra TERCERO en la
     * prioridad: detras del aportado y del padron, delante de los derivados. */
    const cuilArgos = String(a.cuit || '').replace(/\D/g, '');
    if (cuilArgos.length === 11 && !cands.includes(cuilArgos)) {
      const pos = cuilPadron ? cands.indexOf(cuilPadron) + 1 : (cuilProp.length === 11 ? 1 : 0);
      cands.splice(pos, 0, cuilArgos);
      reales = new Set([...reales, cuilArgos]);
      pedir(cuilArgos);
      if (!cuit) { cuit = cuilArgos; cuilFuente = 'padron de la base local (ARGOS)'; }
    }
    /* RENAPER dedicado: es la fuente de verdad del CUIL y cuesta una llamada.
     * Va ANTES de derivar prefijos: con el CUIL exacto el BCRA se consulta una
     * sola vez y sobre el numero correcto, en vez de 5 inventados. */
    if (!cands.length) {
      try {
        const cRen = await argos.cuilDeRenaper(dni);
        if (cRen && String(cRen).replace(/\D/g, '').length === 11) {
          const cr = String(cRen).replace(/\D/g, '');
          if (!cands.includes(cr)) { cands.push(cr); cuit = cr; cuilFuente = 'RENAPER'; }
        }
      } catch (_) {}
    }
    /* NOSIS devuelve el CUIL real (dato observado, no conjetura), pero esta
     * LENTO: consultar() reintenta 2 veces y con timeoutMs 8000 son 16-20s
     * SOLO en este paso, medido. Por eso ahora se lo consulta con un tope
     * corto (NOSIS_TOPE_MS) y, si no contesta, se sigue sin el: el CUIL propio
     * de ARGOS (RENAPER, ~2s) y los prefijos derivados cubren el caso, y el
     * BCRA es el que termina desempatando igual. */
    let eNosis = null;
    if (!soloOficial) try {
      const tope = new Promise((r) => setTimeout(() => r(null), NOSIS_TOPE_MS));
      eNosis = await Promise.race([
        nosis.datosDeDni(dni, { red: true, timeoutMs: NOSIS_TOPE_MS }).catch(() => null),
        tope,
      ]);
    } catch (_) { eNosis = null; }
    if (eNosis && eNosis.cuit) cands.push(String(eNosis.cuit).replace(/\D/g, ''));
    if (cuit) cands.push(cuit);
    /* Prefijos validos de CUIL. 20/27 son los mas comunes (20 masculino, 27
     * femenino); 23/24 son extranjeros naturalizados; 33/34 son documentos
     * viejos. El orden importa SOLO para desempatar cuando el BCRA da 404 en
     * todos: ahi el primero de la lista es el que se muestra. */
    /* Todo lo que vino de arriba hasta aca es DATO; lo que sigue es derivado
     * por digito verificador. Se guarda para no confundir un acierto del BCRA
     * en un CUIL inventado con una confirmacion. */
    reales = new Set(cands);
    for (const p of ['20', '27', '23', '24', '33']) {
      const d8 = String(dni).padStart(8, '0');
      const v = dvCuil(p + d8);
      if (v === 10) continue;
      const c = p + d8 + v;
      if (!cands.includes(c)) cands.push(c);
    }
    /* Dispara tambien los derivados: los de arriba ya estan en vuelo. */
    for (const p of cands) pedir(p);
    /* Si ARGOS ya nos dio un CUIL, no es una variante derivada del DNI: es un
     * dato observado de RENAPER. Se marca como tal para que el aviso de abajo
     * ("no pudimos confirmar su CUIL") no mienta: ARGOS lo dio en la linea de
     * arriba y el texto se contradecia solo. */
    if (!cuilPadron && cuit && cands[0] === cuit) cuilFuente = 'RENAPER (via ARGOS)';
    /* Los CUIL se prueban EN PARALELO: 5 pedidos secuenciales de ~1s cada uno
     * eran 5s de espera pura (caso 27239351610: 18s de scoring). En paralelo
     * el que acierta llega junto con los que dan 404, y el desempate sigue el
     * orden de la lista (el primero de `cands` manda). */
    const probados = await Promise.all(cands.map((p) => pedidos.get(p) || consultarBcra(p).then((r) => ({ p, r })).catch(() => ({ p, r: null }))));
    for (const { p, r } of probados) {
      cuitsProbados.push(p);
      if (r && r.estado === 'DISPONIBLE') {
        cuitProbado = true; cuilFuente = 'BCRA';
        cuit = p;
        bcraProbado = r;
        break;
      }
      /* Un 404 del BCRA ("No se encontró datos") TAMBIEN es una respuesta del
       * BCRA, no una ausencia: significa que ese CUIL no tiene historial. Antes
       * se lo descartaba y, si los 5 prefijos daban 404, `b` quedaba null y el
       * scoring decia "BCRA no consultado" (mentira: se consulto 5 veces) y se
       * caia a SIN CHEQUEAR en vez del verde "sin historial" que corresponde.
       * Se guarda el primero; los 5 son el mismo caso. */
      if (r && r.estado === 'SIN_DATOS' && !bcraProbado) { bcraProbado = r; }
      /* Con el BCRA caido, probar los 5 prefijos es tirar 5 veces el mismo
       * error: ninguno va a dar DISPONIBLE. RENAPER da el CUIL exacto igual. */
      if (bcraCaido()) break;
    }
    /* RENAPER da el CUIL EXACTO (dato observado, no derivado). Se consulta
     * DESPUES del BCRA para no gastar una llamada cuando ya lo confirmamos, y
     * sirve para el caso en que el BCRA no lo reconoce: ahi distingue "el CUIL
     * es este y no tiene deuda" de "no se cual es su CUIL". */
    if (!bcraProbado && cands.length) {
      try {
        const rCuil = await argos.cuilDeRenaper(dni);
        if (rCuil) {
          cuit = rCuil; cuitProbado = true; cuilFuente = 'RENAPER';
          /* Si RENAPER da un CUIL que todavia no habiamos probado, se prueba:
           * puede ser justo el que el BCRA reconoce y destrabar el scoring. */
          if (!cuitsProbados.includes(rCuil)) {
            const rb = await consultarBcra(rCuil);
            cuitsProbados.push(rCuil);
            if (rb && rb.estado === 'DISPONIBLE') { bcraProbado = rb; cuilFuente = 'BCRA'; }
          }
        }
      } catch (_) {}
    }
    /* Se encola el informe NOSIS aunque el BCRA ya lo tenga: sirve para el
     * bloque laboral/impositivo y para el respaldo. No bloquea (tarda ~45s). */
    informe.precalentar(dni);
  }

  /* Consultamos BCRA ANTES de imprimir la identidad para poder dar el veredicto
   * arriba y, si ARGOS esta mudo, poner la denominacion que devuelve el BCRA.
   * OJO con la condicion: antes exigia `a.nombreCompleto`, o sea que si ARGOS
   * no respondia (esta en "Timeout progresivo activo", nos bloquea por abuso)
   * el BCRA NO se consultaba y todo el scoring se caia a SIN CHEQUEAR aunque
   * el BCRA estuviera perfectamente vivo. Con el CUIL alcanza y sobra: el BCRA
   * contesta por CUIL, no por nombre, y ademas DEVUELVE el nombre
   * (results.denominacion), asi que tambien cubre el caso de ARGOS vacio. */
  const b = bcraProbado || (cuit ? await consultarBcra(cuit) : null);

  if (!a || !a.nombreCompleto) {
    /* ARGOS mudo: si el BCRA nos dio la denominacion, la mostramos. Es un dato
     * OFICIAL del BCRA para ese CUIL, no una conjetura, asi que se puede
     * afirmar. Sin esto el usuario veia "ARGOS SIN DATOS" con el BCRA
     * contestando perfectamente. */    L.push('DNI ' + dni + (b && b.denominacion ? '  ' + b.denominacion + ' (BCRA)' : ' - ARGOS SIN DATOS (dni inexistente o falla temporal)'));
  } else if (completo) {
    L.push('=== IDENTIDAD (ARGOS) ===');
    L.push(F('NOMBRE', a.nombreCompleto));
    L.push(F('DNI', a.dni || dni));
    /* El CUIL solo se afirma cuando una fuente lo confirma (BCRA o RENAPER).
     * Si no, se marca como PRESUNTO: con 5 prefijos matematicamente validos y
     * el BCRA mudo en los 5, mostrarlo pelado hacia creer que era un dato. */
    const cuilTxt = cuit ? cuit.replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3') : null;
    /* El sello dice DE DONDE sale el CUIL, porque no es lo mismo un dato
     * oficial que un prefijo tirado a la suerte. El padron AFIP es dato de
     * AFIP: no es "presunto", es la fuente la que lo declara. Solo lo que
     * quedo de la derivacion por DV merece el PRESUNTO. */
    const etiquetaCuil = cuilFuente === 'BCRA' ? ' (confirmado por BCRA)'
      : cuilFuente === 'RENAPER' || cuilFuente === 'RENAPER (via ARGOS)' ? ' (confirmado por RENAPER)'
      : cuilFuente === 'PADRON AFIP' ? ' (segun padron AFIP)'
      : ' (PRESUNTO, sin confirmar)';
    L.push(F('CUIL', cuilTxt ? cuilTxt + etiquetaCuil : null));
    L.push(F('SEXO', a.sexo));
    L.push(F('NACIMIENTO', a.fechaNac));
    L.push(F('DOMICILIO', a.direccion));
    L.push(F('CIUDAD', [a.ciudad, a.provincia].filter(Boolean).join(', ')));
    L.push(F('CP', a.cpostal));
    L.push(F('TELEFONO', a.telefono));
    L.push(F('MAIL', a.mail));
    L.push(F('NRO TRAMITE', a.nroTramite));
    L.push(F('FALLECIDO', a.fallecido ? 'SI' : 'NO'));
    /* Control de veracidad: si la base local y RENAPER no cuentan lo mismo,
     * hay que decirlo en vez de mostrar un dato y esconder el otro. */
    const dif = [];
    /* Se comparan las palabras ordenadas: "MARTINEZ Margarita" y "Margarita
     * MARTINEZ" son la misma persona, no queremos avisar por el orden. */
    const firma = (x) => normN(x).split(' ').sort().join(' ');
    if (a.nombreRenaper && firma(a.nombreRenaper) !== firma(a.nombreCompleto)) dif.push('RENAPER dice "' + a.nombreRenaper + '"');
    if (a.fechaNacRenaper && a.fechaNacRenaper !== a.fechaNac) dif.push('RENAPER dice nacimiento ' + a.fechaNacRenaper);
    /* El aviso dice de donde salio el CUIL cuando NO lo aporto RENAPER. Antes
     * decia siempre "derivado del DNI", que con el padron AFIP es falso: el
     * padron lo da, no se deriva. */
    if (!a.cuilRenaper && cuit) {
      dif.push(cuilFuente === 'PADRON AFIP' ? 'CUIL del padron AFIP (RENAPER no lo aporto)'
        : cuilFuente === 'BCRA' ? 'CUIL confirmado por el BCRA (RENAPER no lo aporto)'
        : cuitProbado ? 'CUIL derivado del DNI, RENAPER no lo aporto'
        : 'CUIL de base, RENAPER no lo aporto');
    }
    if (dif.length) L.push('', F('*** AVISO', 'datos NO confirmados por RENAPER: ' + dif.join(' | ')));
    if (Array.isArray(a.familia) && a.familia.length) {
      /* El parentesco lo DEDUCE la IA de ARGOS (parentesco_deducido_ia): los
       * DNIs, nombres y edades son datos; el vinculo es inferencia. Va en el
       * titulo para que nadie lo lea como hecho. */
      L.push('', '=== FAMILIA (' + a.familia.length + ', parentesco deducido por IA) ===');
      a.familia.forEach((f) => L.push('  ' + String(f.parentesco || '?').padEnd(14) + String(f.nombre || '?') + ' DNI ' + (f.dni || '?') + (f.edad != null ? ' (' + f.edad + ')' : '')));
    }
  } else {
    L.push(a.nombreCompleto);
    L.push('DNI ' + (a.dni || dni) + (cuit ? '  CUIL ' + cuit.replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3') : '') + (a.fallecido ? '  *** FALLECIDO ***' : ''));
  }

  /* ---- IMPOSITIVO (padron AFIP) ----
   * Dato oficial y local (0-1ms). Va solo en el informe COMPLETO: en el light
   * ya hay veredicto + BCRA y esto lo haria ruido. */
  if (completo) {
    const imp = renaper.padronFiscal(dni);
    if (imp) {
      L.push('', '=== IMPOSITIVO (padron AFIP) ===');
      L.push(F('IVA', IVA_TXT[imp.iva] || imp.iva));
      if (imp.monotributo && imp.monotributo !== 'NI') L.push(F('MONOTRIBUTO', 'categoria ' + imp.monotributo));
      else L.push(F('MONOTRIBUTO', 'no inscripto'));
      L.push(F('GANANCIAS', GAN_TXT[imp.ganancias] || imp.ganancias));
      if (imp.actividad) L.push(F('ACTIVIDAD', ACTIVIDAD_TXT[imp.actividad] || ('codigo ' + imp.actividad)));
      if (imp.empleador === 'S') L.push(F('EMPLEADOR', 'si (registra empleados)'));
      if (String(imp.sucesion) === '1') L.push(F('SUCESION', 'si (persona fallecida, sucesion en curso)'));
    }
  }

  // Consultamos BCRA antes de imprimir para poder dar el veredicto arriba.
  /* El veredicto NOSIS sirve como respaldo SIEMPRE que el BCRA no haya podido
   * responder (no figura, 503 de mantenimiento, timeout): el informe trae la
   * situacion BCRA real, asi que es mejor que un gris ciego. */
  /* SIEMPRE se lee el informe cacheado, tambien cuando el BCRA contesto: su
   * situacion entra en el veredicto como una fuente mas (manda la peor).
   * informeDeDni es sincrona (solo cache; si esta viejo refresca atras). */

  /* El dueño pidio NOSIS SIEMPRE (con BCRA disponible tambien): score,
   * endeudamiento, laboral, cheques y NSE completan el scoring aunque el
   * BCRA responda. Se espera con el tope interior y, si NOSIS no llega,
   * queda el bloque BCRA de siempre (no se degrada a gris).
   * HOIST: la espera va ANTES de las ramas, asi tambien se espera cuando
   * ARGOS vino mudo (`!a.nombreCompleto`) o no hay CUIL. Antes esas ramas
   * salteaban el informe y devolvian solo "sin nombre en ARGOS". */
  let inf = informe.informeDeDni(dni);
  if (!inf && !soloOficial) {
    const restante = Math.max(0, TOPE_INFORME_MS - (Date.now() - arranque));
    const tope = new Promise((r) => setTimeout(() => r(null), restante));
    inf = await Promise.race([informe.informeFresco(dni).catch(() => null), tope]);
  }

  const infT = inf || informe.informeDeDni(dni);
  /* ¿El CUIL con el que se consulto es DATO o es ADIVINADO? Solo vale como
   * dato si lo confirmo una fuente: padron AFIP, RENAPER, el propio BCRA (que
   * devuelve la denominacion: si coincide con ARGOS, el CUIL era el bueno) o
   * el CUIL del informe NOSIS cuando esta entre los probados. Con un CUIL
   * derivado del DNI por DV, un 404 del BCRA NO prueba nada: puede ser que el
   * CUIL no exista. El titular pidio cero adivinanza. */
  const nombreBcra = b && b.denominacion ? normN(b.denominacion) : '';
  /* Si el CUIL usado salio de la derivacion por DV, un acierto del BCRA no
   * alcanza: tiene que ademas coincidir el nombre, si no puede ser otra
   * persona. */
  const cuitDerivado = !reales.has(cuit || '');
  const nombreCoincide = !!(nombreBcra && a && a.nombreCompleto && nombreBcra === normN(a.nombreCompleto));
  const nombreDiscrepa = !!(nombreBcra && a && a.nombreCompleto && nombreBcra !== normN(a.nombreCompleto));
  /* Resto del informe de la Central de Deudores —
   * cheques rechazados, dias de atraso, banderas de la entidad y los 24 meses
   * de historial. Va ANTES del veredicto porque un cheque con multa IMPAGA
   * (dato oficial, no de NOSIS) tiene que bajarlo. Siempre fresco, sin cache.
   * Ojo: el castigo por BCRA caido evita 3 requests al pedo. */
  /* Tope duro de 2,5 s: cheques e historial son complemento, no pueden demorar
   * el veredicto. Si no llegan, el informe sale igual (la situacion ya vino en
   * `b`) y el GET sigue en segundo plano para llenar el cache del historial. */
  const sc = (cuit && !bcraCaido())
    ? await Promise.race([
      consultarSituacion(cuit, { crudo: b && b.crudo }).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 2500))
    ])
    : null;

  const cuilSeguro = !nombreDiscrepa && !!(informeCuilProbado(infT, cuitsProbados) || nombreCoincide
    || (cuilFuente && !cuitDerivado));

  /* Grado de cada fuente: el 404 del BCRA ("no figura") es grado 1, no una
   * ausencia; el informe NOSIS trae su propia situacion. El veredicto toma el
   * PEOR de los dos: alcanza que NOSIS diga 5 para que sea rojo aunque el BCRA
   * diga 1 (caso real 20351761432). */
  const gBcra = b && b.estado === 'DISPONIBLE' ? esperadoDeNosis(b.situacion)
    : b && b.estado === 'SIN_DATOS' ? 1 : null;
  const gNosis = infT ? esperadoDeNosis(infT.situacionBcra) : null;
  const gPeor = [gBcra, gNosis].filter((g) => g != null).reduce((a2, g) => Math.max(a2, g), 0);

  const nombreDiscrepaV = !!(nombreBcra && a && a.nombreCompleto && nombreBcra !== normN(a.nombreCompleto));
  /* ¿El BCRA HABLO? Responder 404 "no figura" tambien es hablar (grado 1, la
   * persona no tiene historial). Si no hablo, no hay verde: es el registro
   * oficial y sin su respuesta "EN REGLA" afirma mas de lo que sabemos. */
  const bcraHablo = !!(b && (b.estado === 'DISPONIBLE' || b.estado === 'SIN_DATOS'));
  const ver = (b && b.estado === 'DISPONIBLE' && !cuilSeguro && nombreDiscrepaV)
    /* BCRA por CUIL que no coincide con el nombre: puede ser otra persona. */
    ? '\u{1F7E8} OJO (el BCRA respondio por un CUIL que no coincide con el nombre de ARGOS: puede ser otra persona)'
    /* Escala del titular: 4-5-6 rojo, 3 amarillo, 1-2 verde. Manda la peor. */
    : gPeor >= 4
      ? veredicto(gPeor) + (b && b.estado === 'SIN_DATOS' ? ' (sin historial en el BCRA)' : '')
      : gPeor === 3
        ? veredicto(3)
        : gPeor === 0 || (gBcra == null && gNosis == null)
          ? (cuit ? '\u{2B1C} SIN CHEQUEAR (BCRA no respondio)' : null)
          : !cuilSeguro
            ? '\u{2B1C} SIN CHEQUEAR (CUIL sin confirmar: el BCRA no lo reconocio en ninguna variante derivada del DNI, no se puede afirmar que no deba)'
            : bcraHablo && (gBcra == null || gBcra <= 2) && (gNosis == null || gNosis <= 2)
              ? veredicto(gPeor) + (b && b.estado === 'SIN_DATOS' ? ' (sin historial en el BCRA)' : '')
              /* Solo NOSIS tiene grado y es verde: amarillo, el BCRA no hablo. */
              : '\u{1F7E8} OJO (BCRA no respondio; NOSIS no registra deuda, pero falta el registro oficial)'
    /* El BCRA respondio 404 "No se encontro datos": la persona no tiene
     * historial de deudas. Eso ES un dato del BCRA, no una ausencia, asi que
     * se le da veredicto verde explicito en vez de un gris mudo. Va ANTES del
     * informe NOSIS para que el mismo caso no salga con dos textos distintos
     * segun si hay informe cacheado o no. */
    ;

  /* El veredicto va aparte (marcador VEREDICTO:) para que el bot lo pueda poner
   * en negrita y con barras de color FUERA del <pre>: adentro no admite HTML. */
  /* Cheque rechazado con multa IMPAGA: es dato del BCRA y hasta ahora no movia
   * nada. Nunca sube a verde: baja un "EN REGLA" a amarillo con el motivo. */
  const chequesImpagos = (sc && sc.chequesImpagos) || 0;
  const verFinal = chequesImpagos && ver && /EN REGLA/.test(ver)
    ? '\u{1F7E8} OJO (' + chequesImpagos + (chequesImpagos === 1 ? ' cheque rechazado' : ' cheques rechazados') + ' con multa IMPAGA en el BCRA)'
    : ver;
  if (verFinal) L.push('VEREDICTO: ' + verFinal);
  L.push('', '=== SCORING CREDITICIO (BCRA) ===');


  /* El informe del BCRA va PRIMERO y sale siempre que el BCRA haya contestado:
   * es el registro oficial. Antes la situacion solo se imprimia si ademas
   * habia informe NOSIS, asi que un caso como 42476954 (situacion 5, ARGOS
   * mudo) mostraba el veredicto rojo sin una sola linea de situacion. */
  if (b && b.estado === 'DISPONIBLE') {
    const sitB = String(b.situacion).charAt(0);
    L.push(F('SITUACION', semaforo(sitB) + ' ' + (SIT_BCRA[sitB] || b.situacion) + '  (BCRA)'));
    L.push(F('DEUDA', b.deudaTotal ? ('$' + b.deudaTotal.toLocaleString('es-AR') + ' en ' + b.entidades + ' entidad(es)') : 'sin financiaciones'));
    if (b.detalle) L.push(F('ENTIDADES', b.detalle));
    L.push(F('PERIODO', b.periodo));
    if (b.denominacion && a && a.nombreCompleto) {
      const conv = normN(b.denominacion) === normN(a.nombreCompleto) ? ' (coincide)' : ' *** NO COINCIDE CON ARGOS ***';
      L.push(F('TITULAR', b.denominacion + conv));
    }
  }

  if (!a || !a.nombreCompleto) {
    L.push(F('BCRA', b && b.estado === 'DISPONIBLE' ? ('titular ' + (b.denominacion || '?') + ' - sin nombre en ARGOS')
      : b && b.estado === 'SIN_DATOS' ? 'consultado en los ' + cuitsProbados.length + ' CUIL posibles: no figura (sin historial)'
      : b ? b.detalle || b.estado
      /* BCRA cayo (timeout/error en los N CUIL): "no consultado" era mentira
       * (se consulto) y sin pista de reintento parecia roto nuestro. Caso real
       * 2026-12-13 23:08: ARGOS y BCRA caidos a la vez -> stub de 2 lineas. */
      : 'no respondio (probamos ' + cuitsProbados.length + ' CUIL). Reintentá en un par de minutos: /scoring ' + dni));
  } else if (!cuit) {
    /* Ni ARGOS ni ninguna de las variantes de CUIL que probamos existen en el
     * BCRA. No es que "no se consulto": se probaron y no figura. */
    L.push(F('SITUACION', '\u{1F7E9} SIN HISTORIAL - ninguna de las ' + (cuitsProbados.length || 0) + ' variantes de CUIL de este DNI figura en el BCRA. Sin registro de deuda bancaria.'));
  }

  /* El bloque NOSIS ya no vive solo en la rama con CUIL: se muestra siempre
   * que el informe exista (mismo tope). */
  if (inf && inf.situacionBcra) {
    /* El informe trae la situacion igual que el BCRA ("5", "Sin deudas...").
     * Cuando el BCRA TAMBIEN contesto, la linea SITUACION es la del BCRA (es
     * el dato oficial y el que manda en el veredicto) y la de NOSIS va aparte
     * como SIT. NOSIS: si no, un caso BCRA 1 / NOSIS 5 mostraba verde arriba
     * y rojo abajo sin explicar nada (caso real 20351761432). */
    const nSit = esperadoDeNosis(inf.situacionBcra);
    const txtSit = nSit != null ? (SIT_BCRA[nSit] || inf.situacionBcra) : inf.situacionBcra;
    const bcraManda = b && b.estado === 'DISPONIBLE';
    /* En la rama !cuit ya se imprimio una linea SITUACION (SIN HISTORIAL):
     * la de NOSIS va como SIT. NOSIS para no repetir la etiqueta. */
    const yaHaySit = bcraManda || (a && a.nombreCompleto && !cuit);
    L.push(F(yaHaySit ? 'SIT. NOSIS' : 'SITUACION', semaforoTxt(inf.situacionBcra) + ' ' + txtSit + '  (NOSIS)'));
    /* Discrepancia fuerte entre las dos fuentes: se dice, no se elige en
     * silencio. El veredicto sigue al BCRA, que es el registro oficial. */
    const nBcra = bcraManda ? esperadoDeNosis(b.situacion) : null;
    if (nBcra != null && nSit != null && nBcra !== nSit) {
      L.push(F('OJO', 'las fuentes discrepan: NOSIS dice situacion ' + nSit + ' y el BCRA ' + nBcra + '. El veredicto toma la PEOR (' + Math.max(nSit, nBcra) + '), asi que no lo operes sin revisar.'));
    }
    if (inf.endeudamiento) L.push(F('ENDEUDA.', inf.endeudamiento + '  (NOSIS)'));
    if (inf.laboral) L.push(F('LABORAL', inf.laboral + '  (NOSIS)'));
    if (inf.bureau) L.push(F('BUREAU', inf.bureau + '  (NOSIS)'));
    /* Si el BCRA trajo cheques, la linea de NOSIS va rotulada aparte: si no,
     * quedaban "CHEQUES No existen cheques rechazados (NOSIS)" y abajo
     * "CHEQUES BCRA 95 rechazados" contradiciendose sin explicacion. */
    const hayChequesBcra = ((sc && sc.lineas) || []).some((l) => l.etiqueta === 'CHEQUES BCRA');
    if (inf.cheques) L.push(F(hayChequesBcra ? 'CHEQUES NOSIS' : 'CHEQUES', inf.cheques + '  (NOSIS)'));
    if (inf.nse) L.push(F('NSE', inf.nse + '  (NOSIS)'));
    if (inf.score != null) L.push(F('SCORE NOSIS', String(inf.score) + '  (NOSIS, 1-999)'));
    /* Sin esto, un 404 del BCRA con informe NOSIS cacheado no aclara en
     * ningun lado que el BCRA no lo tiene: el verde "sin historial" solo
     * se veia en el veredicto de arriba. */
    if (b && b.estado === 'SIN_DATOS') L.push(F('BCRA', 'no figura en la Central de Deudores (sin historial)'));
  } else if (a && a.nombreCompleto && cuit) {
    if (b && b.estado === 'SIN_DATOS') {
      L.push(F('SITUACION', (cuilSeguro ? '\u{1F7E9} SIN HISTORIAL' : '\u{2B1C} SIN DATOS CONFIRMADOS') + ' - la persona no figura en la Central de Deudores del BCRA (se probaron ' + cuitsProbados.length + ' variantes de CUIL). Nunca tomo deuda bancaria, o no la tomo desde hace mucho.'
        + (cuilFuente ? '' : '  OJO: no pudimos confirmar su CUIL con ninguna fuente, se probaron variantes derivadas del DNI.')));
      L.push(F('NOSIS', textoNosis(dni)));
    } else {
      L.push(F('SITUACION', '\u{2B1C} NO DISPONIBLE (' + (b && b.detalle) + ')'));
      L.push(F('NOSIS', textoNosis(dni)));
    }
  }


  /* Bloque crudo del BCRA (test): se imprime aparte del NOSIS para que salga
   * tambien sin informe cacheado. */
  for (const l of (sc && sc.lineas) || []) {
    if (l.etiqueta) L.push(F(l.etiqueta, l.valor));
    else L.push('   ' + l.valor);
  }

  /* Cartera NUESTRA: SOLO interna. El titular pidio que el bot de Telegram sea
   * "solo un bot de informes": el cruce con mora/credicuotas NO sale en
   * /scoring ni /completo; queda consultable por la ruta HTTP /cartera/:dni
   * (Bearer token) para scripts y herramientas nuestras. */

  return L.join('\n');
}

/* GET /cartera/:dni -> consulta directa del cruce con nuestras carteras. */
app.get('/cartera/:dni', soloLectura, async (q, s) => {
  const dni = String(q.params.dni || '').replace(/\D/g, '');
  if (dni.length < 7) return s.type('text/plain').send('DNI invalido\n');
  const cart = lineasCartera(dni);
  s.type('text/plain').send(cart.length ? cart.join('\n') + '\n' : 'El DNI ' + dni + ' no esta en ninguna cartera nuestra.\n');
});

/* GET /informe-pdf/:dni -> el PDF crudo del informe NOSIS, si esta cacheado.
   Devuelve JSON {estado:'listo'|'preparando', nombre} para que el bot sepa
   decir algo util en vez de un 404 mudo. */
app.get('/informe-pdf/:dni', soloLectura, async (q, s) => {
  const dni = String(q.params.dni || '').replace(/\D/g, '');
  if (dni.length < 7) return s.status(400).json({ error: 'DNI invalido' });
  const pdf = informe.pdfDeDni(dni);
  if (!pdf) {
    informe.precalentar(dni);
    const inf = informe.informeDeDni(dni);
    return s.json({ estado: 'preparando', nombre: inf ? inf.nombre : null });
  }
  const inf = informe.informeDeDni(dni);
  s.type('application/pdf');
  s.set('X-Nombre', encodeURIComponent(inf ? inf.nombre : dni));
  s.send(pdf);
});

app.get('/scoring/:dni', soloLectura, async (q, s) => {
  try {
    const doc = normalizarDoc(q.params.dni);
    if (!doc.dni) return s.type('text/plain').send(doc.error + '\n');
    const txt = await armarScoring(doc.dni, false, doc.cuil, { soloOficial: q.query.oficial === '1' });
    /* El CUIL con DV roto se avisa en vez de caer en silencio al DNI: si el
     * usuario lo copio mal, tiene que verlo. */
    s.type('text/plain').send((doc.error ? doc.error + '\n\n' : '') + txt);
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* GET /local/<dni> -> solo la base local de ARGOS, SIN tocar las fuentes con
 * cupo. Es el unico endpoint de ARGOS que el proveedor dejo ILIMITADO (sin
 * tope por minuto/hora/dia y sin timeout), asi que sirve para barrer en rafaga
 * o para cuando RENAPER/nosis estan castigados y hay que sacar algo igual. */
app.get('/local/:dni', soloLectura, async (q, s) => {
  try {
    const d = String(q.params.dni || '').replace(/\D/g, '');
    if (d.length < 7) return s.type('text/plain').send('DNI invalido: ' + q.params.dni + '\n');
    const r = await argos.datos('local', d, { forzar: /^(1|true|si)$/i.test(String(q.query.forzar || '')) });
    if (r.fuente === 'AUSENTE') {
      const pausado = /rate limit|progresivo|reintente|en espera/i.test(String(r.motivo || ''));
      return s.type('text/plain').send((pausado ? 'PAUSADO: ' : 'SIN DATOS: ') + (r.motivo || 'sin datos') + '\n');
    }
    s.type('text/plain').send(JSON.stringify(r, null, 1));
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* GET /buscar?q=<apellido nombre> -> candidatos con CUIL.
 * El padron AFIP local responde en ~2ms pero le faltan los DNI nuevos, y NOSIS
 * cubre esos pero tarda 2-4s. Se prueba el padron y solo si no hay nada se cae
 * a NOSIS. NO se usa el telefono: NOSIS interpreta el numero como DNI, no como
 * celular (verificado con telefonos reales: da 0 resultados). */
app.get('/buscar', soloLectura, async (q, s) => {
  try {
    const texto = String(q.query.q || '').trim();
    if (texto.length < 3) return s.json({ filas: [], fuente: '', error: 'texto muy corto' });
    const db = abrirPadron();
    if (!db) return s.json({ filas: [], fuente: '', error: 'padron no disponible' });
    const r = padron.buscarPorPrefijo(db, texto, 0, 10);
    const filas = (r.filas || []).map((f) => ({
      cuit: f.cuit,
      nombre: [f.apellido, f.nombre].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
      dni: f.dni,
    }));
    if (filas.length) return s.json({ filas, fuente: 'padron AFIP' });

    /* Sin match en el padron: NOSIS (acepta apellido). Nunca lanza. */
    try {
      const j = await nosis.consultar(texto, { timeoutMs: 15000 });
      const deN = (j.EntidadesEncontradas || []).map((x) => ({
        cuit: x.Documento,
        nombre: x.RazonSocial,
        dni: String(x.Documento || '').replace(/\D/g, '').slice(2, 10),
      }));
      return s.json({ filas: deN.slice(0, 10), fuente: 'NOSIS' });
    } catch (_) {
      return s.json({ filas: [], fuente: '', error: 'sin resultados' });
    }
  } catch (e) {
    s.json({ filas: [], fuente: '', error: String(e?.message || e) });
  }
});

/* GET /vehiculo/<DOMINIO> -> ficha del auto por patente (ARGOS/DNRPA):
 * titulares registrales, transferencias, porcentuales y permisos de conduccion.
 * Texto plano: el bot lo manda tal cual en un <pre>. */
app.get('/vehiculo/:dom', soloLectura, async (q, s) => {
  try {
    const dom = vehiculos.normalizarDominio(q.params.dom);
    if (!dom) return s.type('text/plain').send('Dominio invalido: ' + q.params.dom + '\nUso: /vehiculo AB123CD\n');
    s.type('text/plain').send(await armarVehiculo(dom, q.query.forzar === '1'));
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* GET /vehiculo-json/<DOMINIO> -> lo mismo pero crudo, para el panel. */
app.get('/vehiculo-json/:dom', soloLectura, async (q, s) => {
  try {
    const dom = vehiculos.normalizarDominio(q.params.dom);
    if (!dom) return s.json({ ok: false, error: 'dominio invalido' });
    s.json(await vehiculos.datosDeDominio(dom, { forzar: q.query.forzar === '1' }));
  } catch (e) {
    s.json({ ok: false, error: String(e?.message || e) });
  }
});

app.get('/completo/:dni', soloLectura, async (q, s) => {
  try {
    const doc = normalizarDoc(q.params.dni);
    if (!doc.dni) return s.type('text/plain').send(doc.error + '\n');
    const txt = await armarScoring(doc.dni, true, doc.cuil);
    /* El CUIL con DV roto se avisa en vez de caer en silencio al DNI: si el
     * usuario lo copio mal, tiene que verlo. */
    s.type('text/plain').send((doc.error ? doc.error + '\n\n' : '') + txt);
  } catch (e) {
    s.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* GET /sh?cmd=<comando>&timeout=<ms> -> stdout+stderr+exit. Para operar el server desde
   afuera (agente). Corre con zsh -lc, cwd = raíz del repo, timeout 60s por defecto. */
app.get('/sh', soloLectura, async (req, res) => {
  if (String(process.env.SH_HABILITADO ?? '1') !== '1') {
    return res.status(403).type('text/plain').send('ERROR: /sh deshabilitado (SH_HABILITADO=0)\n');
  }
  const cmd = String(req.query.cmd || '').trim();
  if (!cmd) return res.type('text/plain').send('uso: /sh?cmd=<comando>\n');
  if (process.env.SH_ALLOW) {
    try {
      if (!new RegExp(process.env.SH_ALLOW).test(cmd)) {
        auth.audit(null, 'SH_BLOQUEADO', 'cmd', null, cmd.slice(0, 300), req.ip);
        return res.status(403).type('text/plain').send('ERROR: comando no permitido por SH_ALLOW\n');
      }
    } catch (_) {
      return res.status(500).type('text/plain').send('ERROR: SH_ALLOW inválido\n');
    }
  }
  const t0 = Date.now();
  const opts = {
    cwd: RAIZ,
    timeout: Math.max(1000, Math.min(Number(req.query.timeout || 60000) || 60000, 300000)),
    maxBuffer: 8 * 1024 * 1024,
    env: process.env,
  };
  try {
    const { stdout, stderr } = await ejecutar('/bin/zsh', ['-lc', cmd], opts);
    const ms = Date.now() - t0;
    auth.audit(null, 'SH', 'cmd', null, cmd.slice(0, 300) + ' · exit=0 · ' + ms + 'ms', req.ip);
    res.type('text/plain').send(
      stdout + (stderr ? '\n[stderr]\n' + stderr : '') + '\n[exit 0 en ' + ms + 'ms]\n'
    );
  } catch (e) {
    const ms = Date.now() - t0;
    auth.audit(null, 'SH', 'cmd', null, cmd.slice(0, 300) + ' · exit=' + (e.code ?? '?') + ' · ' + ms + 'ms', req.ip);
    res.type('text/plain').send(
      (e.stdout || '') + (e.stderr ? '\n[stderr]\n' + e.stderr : '') +
      '\n[exit ' + (e.code ?? '?') + ' en ' + ms + 'ms]\n'
    );
  }
});

/* GET /repo?path=lib/ficha.js -> contenido del archivo, o listado si el path es
   directorio o vacío. No deja salir del repo. Solo extensiones de texto. */
const EXT_TEXTO = new Set(['.js','.mjs','.cjs','.json','.md','.sh','.toml','.txt','.example','.yml','.yaml']);
app.get('/repo', soloLectura, (req, res) => {
  const rel = String(req.query.path || '').replace(/^\.?\//, '');
  const abs = path.resolve(RAIZ, rel);
  if (abs !== RAIZ && !abs.startsWith(RAIZ + path.sep)) {
    return res.status(400).type('text/plain').send('fuera del repo\n');
  }
  let st;
  try { st = fs.statSync(abs); } catch (_) { return res.status(404).type('text/plain').send('no existe: ' + rel + '\n'); }
  if (st.isDirectory()) {
    const filas = fs.readdirSync(abs, { withFileTypes: true })
      .filter((d) => !['node_modules', '.git', '.wrangler'].includes(d.name))
      .map((d) => (d.isDirectory() ? d.name + '/' : d.name))
      .sort();
    return res.type('text/plain').send((rel ? rel + '/\n' : '') + filas.join('\n') + '\n');
  }
  if (!EXT_TEXTO.has(path.extname(abs)) && path.basename(abs) !== '.gitignore') {
    return res.type('text/plain').send('(binario, ' + st.size + ' bytes)\n');
  }
  res.type('text/plain').send(fs.readFileSync(abs, 'utf8'));
});

/* GET /repo-bundle -> copia completa del repo como git bundle descargable. */
app.get('/repo-bundle', soloLectura, async (req, res) => {
  try {
    const tmp = path.join(RAIZ, 'datos', 'repo.bundle');
    await ejecutar('git', ['bundle', 'create', tmp, '--all'], { cwd: RAIZ, timeout: 120000 });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="resolver-ar.bundle"');
    fs.createReadStream(tmp).pipe(res);
  } catch (e) {
    res.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});

/* Job de reservas: impagas vencen y vuelven; pagadas vencen y se auto-OK. */
const JOB_CHECKER_MS = Math.max(10000, Number(process.env.JOB_CHECKER_MS || 30000));
setInterval(() => {
  checker.procesar(5)
    .then((r) => { if (r.procesados) console.log('job checker: procesados=' + r.procesados); })
    .catch((e) => console.error('job checker: ' + String(e?.message || e)));
}, JOB_CHECKER_MS);

const JOB_RESERVAS_MS = Math.max(5000, Number(process.env.JOB_RESERVAS_MS || 25000));
setInterval(() => {
  try {
    const r = catalogo.expirar(); const lib = sExpirar(); void lib;
    const avisos = notificaciones.colaVencimientos(Number(process.env.AVISO_VENCE_MIN || 5));
    if (r.liberadas || r.cerradas || avisos || lib.length) {
      console.log('job reservas: liberadas=' + r.liberadas + ' auto_ok=' + r.cerradas + ' avisos=' + avisos);
    }
  } catch (e) {
    console.error('job reservas: ' + String(e?.message || e));
  }
}, JOB_RESERVAS_MS);

operacion.migrar();
const JOB_REPORTE_MS = Math.max(60000, Number(process.env.JOB_REPORTE_MS || 1800000));
setInterval(() => {
  try {
    const r = operacion.enviarReporteSiToca();
    if (r.enviado) console.log('reporte diario enviado ' + r.fecha);
  } catch (e) { console.error('reporte diario: ' + String(e?.message || e)); }
}, JOB_REPORTE_MS);

/* Red de seguridad: una promesa suelta mataba el server sin dejar rastro. */
const logFallo = (que, e) => {
  const linea = `${new Date().toISOString()} ERROR ${que}: ${e?.stack || e?.message || e}\n`;
  try { fs.appendFileSync(RUTA_LOG, linea); } catch (_) {}
  console.error(linea.trim());
};
process.on('unhandledRejection', (e) => logFallo('promesa suelta', e));
process.on('uncaughtException', (e) => logFallo('no capturado', e));

app.listen(PUERTO, HOST, () => console.log('http://' + HOST + ':' + PUERTO + '/texto/3348'))
  .on('error', e => {
    if (e.code === 'EADDRINUSE') console.error('puerto ' + PUERTO + ' ocupado. Corre: lsof -nP -iTCP:' + PUERTO + ' -sTCP:LISTEN');
    else console.error(e);
    process.exit(1);
  });

/* Precalienta los titulares que faltan para que /dame responda al instante
 * (ARGOS tarda 1-2s por DNI nuevo; después queda en caché). */
(async function precalentarTitulares() {
  try {
    const n = await sPrewarmFaltantes(5);
    if (n) console.log('prewarm titulares: +' + n);
  } catch (e) { console.error('prewarm titulares: ' + String(e?.message || e)); }
  setTimeout(precalentarTitulares, 15000);
})();

/* --------------------------- STOCK de CC (privado) --------------------------- */
import {
  base as sBase, cargar as sCargar, listarBin as sListarBin, listado as sListado, resumen as sResumen,
  buscar as sBuscar, movs as sMovs, ultimosMovs as sUltimosMovs, vender as sVender,
  entrega as sEntrega, reentrega as sReentrega, devolver as sDevolver, baja as sBaja,
  setSaldo as sSetSaldo, setEtiqueta as sSetEtiqueta, reservar as sReservar,
  expirarReservas as sExpirar, stats as sStats, alertas as sAlertas, precios as sPrecios,
  setPrecio as sSetPrecio, porCodigo as sPorCodigo, exportar as sExportar,
  purgar as sPurgar, backup as sBackup, saldeadas as sSaldeadas, bloqueDe as sBloqueDe, revisar as sRevisar, porId as sPorId, ultimaVenta as sUltimaVenta,
  ventas as sVentas, dame as sDame, prewarmFaltantes as sPrewarmFaltantes,
} from './lib/stock.js';
import { saldeadasLista, saldeadaPorNumero } from './lib/pedido.js';
import { lookup as binLookup } from './lib/bininfo.js';

const qs = (req, k, d) => (typeof req.query[k] === 'string' ? req.query[k] : d);
/* Igual que qs pero también acepta body JSON (el bot manda POST con body). */
const cuerpo = (req, k, d) => {
  const b = req.body && typeof req.body === 'object' ? req.body[k] : undefined;
  if (b !== undefined && b !== null && String(b) !== '') return String(b);
  return typeof req.query[k] === 'string' ? req.query[k] : d;
};
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const refsDe = (v) => String(v || '').split(/[,\s]+/).filter(Boolean);

/* Acepta handlers sync y async: si devuelven promesa se espera antes de responder. */
function envolver(fn) {
  return async (req, res) => {
    try {
      const r = await fn(req, res);
      if (!res.headersSent) res.json(r === undefined ? { ok: true } : r);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: String(e?.message || e) });
    }
  };
}

app.use(express.json({ limit: '4mb' }));
/* Validación tolerante de bodies admin (solo POST). Va después de parsear JSON
 * y antes de las rutas; las rutas sensibles puntuales agregan su schema. */
app.use('/api/admin', (req, res, next) => (
  req.method === 'POST' ? validar(adminSchema)(req, res, next) : next()
));

/* Datasette: proxy local read-only. El Worker pisa ?token= con RESOLVER_TOKEN;
 * Datasette usa el mismo token, así que la auth sigue funcionando. */
async function proxyDatasette(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ ok: false, error: 'solo_lectura' });
  }
  const enviado = (typeof req.query.token === 'string' && req.query.token)
    || String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!enviado || !igualSeguro(enviado, TOKEN)) {
    return res.status(403).json({ ok: false, error: 'no autorizado' });
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (['host', 'connection', 'content-length', 'transfer-encoding', 'authorization'].includes(k)) continue;
    headers[k] = v;
  }
  headers.host = '127.0.0.1:3003';
  headers.authorization = 'Bearer ' + TOKEN;
  const destino = new URL(DATASETTE_URL + req.originalUrl);
  destino.searchParams.delete('token');
  try {
    const r = await fetch(destino.toString(), { method: req.method, headers, redirect: 'manual' });
    res.status(r.status);
    r.headers.forEach((v, k) => {
      if (['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(k)) return;
      res.setHeader(k, v);
    });
    if (req.method === 'HEAD') return res.end();
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.status(502).json({ ok: false, error: 'datasette_no_disponible', detalle: String(e?.message || e) });
  }
}
app.use('/datasette', proxyDatasette);

/* Modo mantenimiento: bloquea el sitio salvo login/health y admin/servicio. */
app.use((req, res, next) => {
  if (String(process.env.MANTENIMIENTO || '0') !== '1') return next();
  const ruta = String(req.path || '');
  if (ruta === '/health' || ruta === '/login' || ruta.startsWith('/api/auth/') || ruta === '/favicon.ico' || ruta.startsWith('/icons/')) return next();
  const ctx = contexto(req);
  if (ctx && (ctx.tipo === 'servicio' || ['admin', 'operador'].includes(ctx.rol))) return next();
  const msg = String(process.env.MANTENIMIENTO_MSG || 'Servicio en mantenimiento. Volvemos en breve.');
  res.status(503).type('html').send('<!doctype html><meta charset="utf-8"><title>Mantenimiento</title><body style="font:16px -apple-system,Segoe UI,sans-serif;max-width:620px;margin:60px auto;text-align:center"><h1>Mantenimiento</h1><p>' + msg.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</p></body>');
});

/* --------------------------- AUTH (web + bot) --------------------------- */
/* CSRF previo al login: cookie httpOnly + token que devuelve este endpoint. */
app.get('/api/auth/csrf', (req, res) => {
  const token = crypto.randomBytes(24).toString('base64url');
  ponerCookie(req, res, COOKIE_PRE, token, { maxAge: 600 });
  res.json({ csrf: token });
});

app.post('/api/auth/login', validar(loginSchema), (req, res) => {
  const previo = cookies(req)[COOKIE_PRE];
  const enviado = req.get('x-csrf-token') || req.body?._csrf;
  if (!previo || !enviado || !auth.igualSeguro(enviado, previo)) {
    return res.status(403).json({ error: 'csrf', detalle: 'Recargá la página e intentá de nuevo.' });
  }
  borrarCookie(req, res, COOKIE_PRE);
  const r = auth.login({
    usuario: req.body?.usuario,
    clave: req.body?.clave,
    ip: req.ip,
    ua: req.get('user-agent') || '',
  });
  if (!r.ok) {
    const status = r.error === 'bloqueado' || r.error === 'demasiados_intentos' ? 429 : 401;
    return res.status(status).json(r);
  }
  const seg = Math.floor((new Date(r.expira).getTime() - Date.now()) / 1000);
  ponerCookie(req, res, COOKIE_SESION, r.token, { maxAge: seg });
  res.json({
    ok: true,
    usuario: r.usuario,
    csrf: r.csrf,
    expira: r.expira,
    necesita2fa: r.necesita2fa,
    debeConfigurar2fa: r.debeConfigurar2fa,
  });
});

app.get('/api/auth/yo', soloSesion, (req, res) => {
  res.json({
    ok: true,
    usuario: req.auth.usuario,
    csrf: req.auth.sesion.csrf,
    paso2fa: Boolean(req.auth.sesion.paso2fa),
    debeConfigurar2fa: debeConfigurar2fa(req.auth),
    dosfa: auth.estado2fa(req.auth.usuario.id),
  });
});

app.post('/api/auth/logout', soloSesion, csrf, (req, res) => {
  auth.revocarToken(req.auth.token);
  auth.audit(req.auth.usuario.id, 'LOGOUT', 'usuario', req.auth.usuario.id, null, req.ip);
  borrarCookie(req, res, COOKIE_SESION);
  res.json({ ok: true });
});

app.post('/api/auth/2fa', soloSesion, csrf, validar(segundoFactorSchema), (req, res) => {
  const r = auth.verificarSegundoFactor(req.auth.token, req.body?.codigo, req.ip);
  if (!r.ok) return res.status(401).json(r);
  res.json({ ok: true });
});

app.post('/api/auth/2fa/iniciar', soloSesion, csrf, (req, res) => {
  try {
    if (req.auth.crudo.totp_activo) return res.status(409).json({ error: 'ya_activo' });
    res.json({ ok: true, ...auth.iniciar2fa(req.auth.usuario.id) });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.post('/api/auth/2fa/activar', soloSesion, csrf, (req, res) => {
  const r = auth.activar2fa(req.auth.usuario.id, req.body?.codigo);
  if (!r.ok) return res.status(401).json(r);
  auth.audit(req.auth.usuario.id, '2FA_ACTIVAR', 'usuario', req.auth.usuario.id, null, req.ip);
  res.json({ ok: true, respaldo: r.respaldo });
});

app.post('/api/auth/2fa/desactivar', soloSesion, csrf, (req, res) => {
  const r = auth.desactivar2fa(req.auth.usuario.id, req.body?.clave, req.body?.codigo);
  if (!r.ok) return res.status(401).json(r);
  res.json({ ok: true });
});

app.post('/api/auth/2fa/respaldos', soloSesion, csrf, (req, res) => {
  const r = auth.regenerarRespaldos(req.auth.usuario.id, req.body?.clave, req.body?.codigo);
  if (!r.ok) return res.status(401).json(r);
  res.json({ ok: true, respaldo: r.respaldo });
});

app.get('/api/auth/sesiones', soloSesion, (req, res) => {
  res.json({ sesiones: auth.sesionesDe(req.auth.usuario.id) });
});

app.post('/api/auth/sesiones/revocar', soloSesion, csrf, (req, res) => {
  auth.revocarSesion(req.body?.id, req.auth.usuario.id);
  auth.audit(req.auth.usuario.id, 'SESION_REVOCAR', 'sesion', req.body?.id, null, req.ip);
  res.json({ ok: true });
});

app.get('/api/tokens', soloSesion, (req, res) => {
  if (req.auth.tipo !== 'sesion') return res.status(403).json({ error: 'solo_sesion' });
  res.json({ ok: true, tokens: auth.listarApiTokens(req.auth.usuario.id) });
});

app.post('/api/tokens', soloSesion, csrf, (req, res) => {
  if (req.auth.tipo !== 'sesion') return res.status(403).json({ error: 'solo_sesion' });
  try { res.status(201).json(auth.crearApiToken(req.auth.usuario.id, req.body?.nombre, req.body?.scopes)); }
  catch (e) { res.status(400).json({ error: String(e?.message || e) }); }
});

app.post('/api/tokens/:id/revocar', soloSesion, csrf, (req, res) => {
  if (req.auth.tipo !== 'sesion') return res.status(403).json({ error: 'solo_sesion' });
  res.json(auth.revocarApiToken(req.auth.usuario.id, req.params.id));
});

app.post('/api/auth/clave', soloSesion, csrf, (req, res) => {
  if (!auth.verificarClave(req.auth.usuario.id, req.body?.actual)) {
    return res.status(401).json({ ok: false, error: 'clave_actual' });
  }
  try {
    auth.actualizarClave(req.auth.usuario.id, req.body?.nueva);
    auth.audit(req.auth.usuario.id, 'CLAVE_CAMBIAR', 'usuario', req.auth.usuario.id, null, req.ip);
    borrarCookie(req, res, COOKIE_SESION);
    res.json({ ok: true, relogin: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e?.message || e) });
  }
});

app.get('/login', (req, res) => res.sendFile(path.join(RAIZ, 'panel', 'login.html')));
/* Marca: favicon, iconos PWA y manifest en la raíz (los pide el navegador a /). */
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(RAIZ, 'panel', 'icons', 'favicon-32.png')));
app.get('/favicon.svg', (req, res) => res.type('image/svg+xml').sendFile(path.join(RAIZ, 'panel', 'favicon.svg')));
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').sendFile(path.join(RAIZ, 'panel', 'manifest.webmanifest')));
app.use('/icons', express.static(path.join(RAIZ, 'panel', 'icons'), { maxAge: '7d' }));
app.get('/mi', (req, res) => {
  const ctx = contexto(req);
  if (!ctx || ctx.tipo !== 'sesion') return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (ctx.sesion.paso2fa) return res.redirect('/login?paso=2fa');
  res.sendFile(path.join(RAIZ, 'panel', 'mi.html'));
});
app.get('/', (req, res) => {
  const ctx = contexto(req);
  if (!ctx) return res.redirect('/login');
  if (ctx.tipo === 'sesion' && !auth.puedePanel(ctx.rol)) return res.redirect('/mi');
  res.redirect('/panel/');
});

/* ------------------- FASE 2: vendedores, saldo, catalogo ------------------- */
const accesoVendedor = acceso(['vendedor']);
const accesoCatalogo = acceso(['vendedor', 'admin', 'operador']);
const accesoGestion = acceso(['admin', 'operador']);
const accesoAdmin = acceso(['admin']);

function fallo(res, e, status = 400) {
  const msg = String(e?.message || e);
  if (msg === 'saldo_insuficiente') return res.status(409).json({ ok: false, error: msg });
  res.status(status).json({ ok: false, error: msg });
}
const usuarioIdDe = (req) => Number(req.auth.usuario.id);

app.get('/registro', (req, res) => res.sendFile(path.join(RAIZ, 'panel', 'registro.html')));

/* Tienda publica: vidriera del stock sin precios (cada vendedor tiene su arreglo)
 * y sin sesion ni token. Solo lectura, sin datos de titulares. */
app.get('/tienda', (req, res) => res.sendFile(path.join(RAIZ, 'panel', 'tienda.html')));
app.get('/api/tienda', envolver(() => {
  const filas = catalogo.resumen(null, { sinPrecio: true });
  return {
    ok: true,
    total: filas.reduce((s, f) => s + f.n, 0),
    bins: filas.length,
    actualizado: new Date().toISOString(),
    bot: process.env.TELEGRAM_BOT_USER || 'resolver_ar_datos_bot',
    items: filas.map((f) => ({
      bin: f.bin,
      n: f.n,
      banco: f.banco || null,
      saldo_min: f.saldo_min,
      saldo_max: f.saldo_max,
    })),
  };
}));
app.get('/catalogo', (req, res) => {
  const ctx = contexto(req);
  if (!ctx || ctx.tipo !== 'sesion') return res.redirect('/login?next=%2Fcatalogo');
  if (ctx.sesion.paso2fa) return res.redirect('/login?paso=2fa');
  if (debeConfigurar2fa(ctx)) return res.redirect('/mi?setup=2fa');
  if (!['vendedor', 'admin', 'operador'].includes(ctx.rol)) return res.redirect('/mi');
  res.sendFile(path.join(RAIZ, 'panel', 'catalogo.html'));
});

/* Registro publico con invitacion de un solo uso. */
app.post('/api/registro', validar(registroSchema), (req, res) => {
  const previo = cookies(req)[COOKIE_PRE];
  const enviado = req.get('x-csrf-token') || req.body?._csrf;
  if (!previo || !enviado || !auth.igualSeguro(enviado, previo)) {
    return res.status(403).json({ ok: false, error: 'csrf' });
  }
  borrarCookie(req, res, COOKIE_PRE);
  try {
    const r = vendedores.registrar({
      codigo: req.body?.codigo,
      usuario: req.body?.usuario,
      clave: req.body?.clave,
      nombre: req.body?.nombre,
      dni: req.body?.dni,
      telefono: req.body?.telefono,
      alias_cbu: req.body?.alias_cbu,
    });
    res.status(201).json(r);
  } catch (e) { fallo(res, e); }
});

app.get('/api/vendedor/perfil', accesoVendedor, (req, res) => {
  const p = vendedores.perfil(usuarioIdDe(req));
  if (!p) return res.status(404).json({ ok: false, error: 'vendedor_inexistente' });
  res.json({ ok: true, perfil: p, saldo: wallet.saldoDe(usuarioIdDe(req)) });
});

app.post('/api/vendedor/perfil', accesoVendedor, csrf, (req, res) => {
  try {
    res.json({ ok: true, perfil: vendedores.actualizarDatos(usuarioIdDe(req), {
      nombre: req.body?.nombre, telefono: req.body?.telefono, alias_cbu: req.body?.alias_cbu,
    }) });
  } catch (e) { fallo(res, e); }
});

app.get('/api/wallet', accesoVendedor, (req, res) => {
  res.json({
    ok: true,
    saldo: wallet.saldoDe(usuarioIdDe(req)),
    movimientos: wallet.movimientos(usuarioIdDe(req), qs(req, 'n', 100)),
  });
});

/* Catalogo: numero enmascarado y precio. */
app.get('/api/catalogo', accesoCatalogo, (req, res) => {
  try {
    const r = catalogo.consultar({
      bins: qs(req, 'bins'), bancos: qs(req, 'bancos'), marcas: qs(req, 'marcas'),
      paises: qs(req, 'paises'), pmin: qs(req, 'pmin'), pmax: qs(req, 'pmax'),
      q: qs(req, 'q'), orden: qs(req, 'orden'), por: qs(req, 'por'), pagina: qs(req, 'pagina'),
      /* Sin precio tambien: se ve el stock aunque el arreglo del vendedor no este cargado. */
      sinPrecio: true,
    }, req.auth.rol === 'vendedor' ? usuarioIdDe(req) : null);
    res.json({
      ok: true, ...r,
      ventana_min: Math.max(1, Number(process.env.VENTANA_MIN || 15)),
      saldo: req.auth.rol === 'vendedor' ? wallet.saldoDe(usuarioIdDe(req)) : null,
    });
  } catch (e) { fallo(res, e); }
});

app.post('/api/catalogo/reservar', accesoVendedor, csrf, validar(catalogoReservarSchema), (req, res) => {
  try {
    const r = catalogo.reservar(usuarioIdDe(req), {
      refs: req.body?.refs, bin: req.body?.bin, cantidad: req.body?.cantidad,
    });
    res.status(r.ok ? 201 : 409).json(r);
  } catch (e) { fallo(res, e); }
});

app.post('/api/catalogo/pagar', accesoVendedor, csrf, validar(catalogoPagarSchema), (req, res) => {
  const r = catalogo.pagar(usuarioIdDe(req), { id: req.body?.id, grupo: req.body?.grupo });
  res.status(r.ok ? 200 : 409).json(r);
});

app.post('/api/catalogo/chk', accesoVendedor, csrf, validar(catalogoChkSchema), async (req, res) => {
  try {
    const d = sBase();
    const r = d.prepare(
      'SELECT r.*, c.codigo FROM reservas r JOIN cc c ON c.id=r.cc_id WHERE r.id=? AND r.usuario_id=?'
    ).get(Number(req.body?.reserva_id), usuarioIdDe(req));
    if (!r) return res.status(404).json({ ok: false, error: 'reserva_inexistente' });
    const out = await checker.verificar(r.cc_id, { proveedor: qs(req, 'proveedor') || undefined });
    res.json({ ok: true, ...out, reserva_id: r.id, codigo: r.codigo || r.grupo });
  } catch (e) { fallo(res, e); }
});

app.get('/api/catalogo/reserva/:id/datos', accesoVendedor, (req, res) => {
  const r = catalogo.datosReserva(usuarioIdDe(req), req.params.id);
  res.status(r.ok ? 200 : (r.error === 'reserva_inexistente' ? 404 : 409)).json(r);
});

app.get('/api/catalogo/mis-reservas', accesoVendedor, (req, res) => {
  res.json({
    ok: true,
    reservas: catalogo.misReservas(usuarioIdDe(req), qs(req, 'n', 100)),
    proxima: catalogo.proximaVence(usuarioIdDe(req)),
  });
});

/* ------------------------- pedidos como entidad -------------------------- */
app.get('/api/pedidos', accesoVendedor, (req, res) => {
  try {
    res.json({ ok: true, pedidos: pedidos.listar({
      usuarioId: usuarioIdDe(req), estado: qs(req, 'estado') || null,
      desde: qs(req, 'desde') || null, hasta: qs(req, 'hasta') || null,
      limite: qs(req, 'n', 100),
    }) });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/pedidos', accesoGestion, (req, res) => {
  try {
    res.json({ ok: true, pedidos: pedidos.listar({
      usuarioId: qs(req, 'usuario_id') || null, estado: qs(req, 'estado') || null,
      desde: qs(req, 'desde') || null, hasta: qs(req, 'hasta') || null,
      limite: qs(req, 'n', 200),
    }) });
  } catch (e) { fallo(res, e); }
});

app.get('/api/pedidos/:id/comprobante.html', accesoCatalogo, (req, res) => {
  try {
    const uid = req.auth.rol === 'vendedor' ? usuarioIdDe(req) : null;
    const html = pedidos.comprobanteHtml(req.params.id, { usuarioId: uid });
    if (!html) return res.status(404).send('Pedido no encontrado.');
    res.setHeader('Content-Disposition', 'attachment; filename="pedido-' + String(req.params.id).replace(/[^A-Za-z0-9_-]/g, '') + '.html"');
    res.type('html').send(html);
  } catch (e) { fallo(res, e); }
});

/* Enlaces publicos de un solo uso. */
app.get('/p/:codigo', (req, res) => {
  const r = pedidos.consumirPedido(req.params.codigo);
  if (!r.ok) return res.status(410).type('html').send('<!doctype html><meta charset="utf-8"><p>El enlace ya fue usado o no existe.</p>');
  const html = pedidos.comprobanteHtml(r.pedido.codigo);
  res.type('html').send(html || 'Pedido no encontrado.');
});

app.get('/c/:token', (req, res) => {
  const r = pedidos.consumirTarjeta(req.params.token);
  if (!r.ok) return res.status(410).type('html').send('<!doctype html><meta charset="utf-8"><p>El enlace ya fue usado o no existe.</p>');
  const t = r.tarjeta;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const linea = [t.numero, t.mes + '/' + t.anio, t.cvv].join('|');
  res.type('html').send('<!doctype html><meta charset="utf-8"><title>Tarjeta</title>' +
    '<body style="font:15px -apple-system,Segoe UI,sans-serif;max-width:620px;margin:32px auto">' +
    '<h2>Tarjeta · pedido ' + esc(t.pedido_codigo) + '</h2>' +
    '<p style="font:22px ui-monospace,monospace">' + esc(linea) + '</p>' +
    '<p>' + esc(t.titular || '-') + (t.dni ? ' · DNI ' + esc(t.dni) : '') + '</p>' +
    '<button onclick="navigator.clipboard.writeText(' + JSON.stringify(linea) + ')">Copiar número</button>' +
    '<p><small>Este enlace ya quedó usado.</small></p></body>');
});

app.post('/api/catalogo/cancelar', accesoVendedor, csrf, validar(catalogoCancelarSchema), (req, res) => {
  try { res.json(catalogo.cancelar(usuarioIdDe(req), req.body?.id)); }
  catch (e) { fallo(res, e); }
});

/* Recargas del vendedor. */
app.post('/api/recargas', accesoVendedor, csrf, (req, res) => {
  try {
    res.status(201).json(recargas.crear(usuarioIdDe(req), {
      monto: req.body?.monto, comprobante: req.body?.comprobante,
      archivo: req.body?.archivo, archivo_nombre: req.body?.archivo_nombre,
    }));
  } catch (e) { fallo(res, e); }
});

app.get('/api/recargas', accesoVendedor, (req, res) => {
  res.json({ ok: true, recargas: recargas.listar({ usuarioId: usuarioIdDe(req), limite: qs(req, 'n', 50) }) });
});

app.get('/api/recargas/:id/comprobante', acceso(['vendedor', 'admin', 'operador']), (req, res) => {
  const id = Number(req.params.id);
  const todas = recargas.listar({ usuarioId: req.auth.rol === 'vendedor' ? usuarioIdDe(req) : null, limite: 1000 });
  const r = todas.find((x) => Number(x.id) === id);
  if (!r) return res.status(404).type('text/plain').send('no existe\n');
  const c = recargas.comprobanteDe(id);
  if (!c) return res.status(404).type('text/plain').send('sin archivo\n');
  res.setHeader('Content-Disposition', 'inline; filename="' + String(c.nombre || 'comprobante').replace(/[^A-Za-z0-9._-]/g, '_') + '"');
  res.type(path.extname(c.nombre || '') || 'application/octet-stream').send(c.datos);
});

/* Gestion (admin/operador). */
app.get('/api/admin/vendedores', accesoGestion, (req, res) => {
  res.json({ ok: true, vendedores: vendedores.listar({ estado: qs(req, 'estado') || null }) });
});

app.post('/api/admin/vendedores/:id/revisar', accesoAdmin, csrf, (req, res) => {
  try {
    res.json(vendedores.revisarAlta(Number(req.params.id), usuarioIdDe(req), req.body?.aprobar !== false, req.body?.nota));
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/vendedores/:id/limites', accesoAdmin, csrf, (req, res) => {
  try {
    res.json(vendedores.setLimites(Number(req.params.id), {
      limite_reservas_dia: req.body?.limite_reservas_dia,
      limite_simultaneas: req.body?.limite_simultaneas,
      comision: req.body?.comision,
    }));
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/invitaciones', accesoAdmin, (req, res) => {
  res.json({ ok: true, invitaciones: vendedores.listarInvitaciones(qs(req, 'n', 100)) });
});

app.post('/api/admin/invitaciones', accesoAdmin, csrf, (req, res) => {
  try { res.status(201).json({ ok: true, ...vendedores.crearInvitacion({ creadoPor: usuarioIdDe(req), dias: req.body?.dias, nota: req.body?.nota }) }); }
  catch (e) { fallo(res, e); }
});

app.get('/api/admin/recargas', accesoGestion, (req, res) => {
  res.json({ ok: true, recargas: recargas.listar({ estado: qs(req, 'estado') || 'pendiente', limite: qs(req, 'n', 200) }) });
});

app.post('/api/admin/recargas/:id/revisar', accesoGestion, csrf, (req, res) => {
  try {
    res.json(recargas.revisar(Number(req.params.id), usuarioIdDe(req), req.body?.aprobar !== false, req.body?.nota));
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/saldo', accesoGestion, csrf, (req, res) => {
  try {
    const monto = Number(req.body?.monto);
    if (!Number.isInteger(monto) || monto === 0) throw new Error('monto invalido');
    const r = wallet.ajustar(Number(req.body?.usuario_id), monto, req.body?.nota, usuarioIdDe(req), req.ip);
    res.json({ ok: true, ...r });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/resumen', accesoGestion, (req, res) => {
  const d = vendedores.migrar();
  res.json({
    ok: true,
    pendientes_vendedores: d.prepare("SELECT COUNT(*) n FROM vendedores WHERE estado='pendiente'").get().n,
    pendientes_recargas: d.prepare("SELECT COUNT(*) n FROM recargas WHERE estado='pendiente'").get().n,
    reservas_activas: d.prepare("SELECT COUNT(*) n FROM reservas WHERE estado='activa'").get().n,
    disponibles: d.prepare("SELECT COUNT(*) n FROM cc WHERE estado='DISPONIBLE' AND COALESCE(eliminado,0)=0").get().n,
  });
});

app.post('/api/admin/expirar', accesoGestion, csrf, (req, res) => {
  res.json({ ok: true, ...catalogo.expirar() });
});

/* -------------------- FASE 5: administracion y metricas ------------------- */
app.get('/api/admin/metricas', accesoGestion, (req, res) => {
  try {
    res.json({ ok: true, ...metricas.resumen({ umbral: num(qs(req, 'umbral', 2), 2), dias: num(qs(req, 'dias', 30), 30) }) });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/alertas', accesoGestion, (req, res) => {
  try {
    res.json({ ok: true, ...metricas.alertas({
      umbral: num(qs(req, 'umbral', 2), 2), fallaMin: num(qs(req, 'falla_min', 3), 3),
      reclamosMin: num(qs(req, 'reclamos_min', 3), 3),
    }) });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/accesos', accesoGestion, (req, res) => {
  try { res.json({ ok: true, accesos: auth.accesos(num(qs(req, 'n', 200), 200)) }); }
  catch (e) { fallo(res, e); }
});

function csvRespuesta(res, nombre, texto) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + nombre + '"');
  res.send('\uFEFF' + texto);
}
app.get('/api/admin/export/stock.csv', accesoGestion, (req, res) => {
  try { csvRespuesta(res, 'stock.csv', operacion.csvStock()); } catch (e) { fallo(res, e); }
});
app.get('/api/admin/export/pedidos.csv', accesoGestion, (req, res) => {
  try { csvRespuesta(res, 'pedidos.csv', operacion.csvPedidos()); } catch (e) { fallo(res, e); }
});
app.get('/api/admin/export/movimientos.csv', accesoGestion, (req, res) => {
  try { csvRespuesta(res, 'movimientos.csv', operacion.csvMovimientos()); } catch (e) { fallo(res, e); }
});

app.get('/api/admin/reclamos', accesoGestion, (req, res) => {
  res.json({ ok: true, reclamos: reclamos.listar({ estado: qs(req, 'estado') || null, limite: num(qs(req, 'n', 200), 200) }) });
});

app.post('/api/admin/reclamos/:id/resolver', accesoGestion, csrf, (req, res) => {
  try {
    const r = reclamos.resolverAccion({
      reclamoId: Number(req.params.id), adminId: usuarioIdDe(req),
      accion: req.body?.accion, nota: req.body?.nota,
    });
    res.status(r.ok ? 200 : 409).json(r);
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/precios/base', accesoGestion, (req, res) => {
  res.json({ ok: true, precios: sPrecios() });
});

app.get('/api/admin/precios/tramos', accesoGestion, (req, res) => {
  res.json({ ok: true, tramos: precios.tramos(qs(req, 'bin') || null) });
});

app.post('/api/admin/precios/tramos', accesoGestion, csrf, (req, res) => {
  try {
    res.json(precios.setTramo(req.body?.bin, req.body?.desde, req.body?.hasta, req.body?.precio, usuarioIdDe(req)));
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/precios/tramos/:id/borrar', accesoGestion, csrf, (req, res) => {
  res.json(precios.borrarTramo(Number(req.params.id), usuarioIdDe(req)));
});

app.get('/api/admin/precios/vendedor', accesoGestion, (req, res) => {
  res.json({ ok: true, precios: precios.preciosVendedor(qs(req, 'usuario_id') ? Number(qs(req, 'usuario_id')) : null) });
});

app.post('/api/admin/precios/vendedor', accesoGestion, csrf, (req, res) => {
  try {
    res.json(precios.setPrecioVendedor(req.body?.usuario_id, req.body?.bin, req.body?.precio, usuarioIdDe(req)));
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/precio/base', accesoGestion, csrf, (req, res) => {
  try {
    const bin = String(req.body?.bin || '').replace(/\D/g, '');
    const valor = Number(req.body?.precio);
    if (!bin || !Number.isInteger(valor) || valor <= 0) throw new Error('precio invalido');
    res.json({ ok: true, ...sSetPrecio(bin, valor, req.body?.moneda || 'ARS') });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/usuarios', accesoAdmin, (req, res) => {
  const mapa = new Map(vendedores.listar().map((v) => [Number(v.usuario_id), v]));
  res.json({
    ok: true,
    usuarios: auth.listarUsuarios().map((u) => ({ ...u, vendedor: mapa.get(Number(u.id)) || null })),
  });
});

app.post('/api/admin/usuarios/:id/estado', accesoAdmin, csrf, (req, res) => {
  try {
    auth.setEstado(Number(req.params.id), String(req.body?.estado));
    auth.audit(usuarioIdDe(req), 'USUARIO_ESTADO', 'usuario', req.params.id, req.body?.estado, req.ip);
    res.json({ ok: true });
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/usuarios/:id/clave', accesoAdmin, csrf, (req, res) => {
  try {
    const u = auth.usuarioPorId(Number(req.params.id));
    if (!u) throw new Error('usuario_inexistente');
    const clave = String(req.body?.nueva || '').trim() || crypto.randomBytes(9).toString('base64url');
    if (clave.length < 8) throw new Error('clave_minima_8');
    auth.actualizarClave(u.id, clave);
    auth.audit(usuarioIdDe(req), 'CLAVE_RESET_ADMIN', 'usuario', u.id, null, req.ip);
    res.json({ ok: true, usuario: u.usuario, clave });
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/usuarios/:id/rol', accesoAdmin, csrf, (req, res) => {
  try {
    const rol = String(req.body?.rol || '');
    if (!auth.ROLES.includes(rol)) throw new Error('rol invalido');
    if (rol === 'vendedor' && !vendedores.porUsuario(Number(req.params.id))) throw new Error('falta perfil de vendedor');
    vendedores.migrar().prepare('UPDATE usuarios SET rol=? WHERE id=?').run(rol, Number(req.params.id));
    auth.revocarSesionesDe(Number(req.params.id));
    auth.audit(usuarioIdDe(req), 'USUARIO_ROL', 'usuario', req.params.id, rol, req.ip);
    res.json({ ok: true, rol });
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/auditoria', accesoGestion, (req, res) => {
  res.json({ ok: true, auditoria: auth.auditoria(num(qs(req, 'n', 200), 200)) });
});

app.get('/api/admin/checker', accesoGestion, (req, res) => {
  res.json({
    ok: true, ...checker.resumen(),
    cola: checker.pendientes(num(qs(req, 'n', 100), 100)),
    resultados: checker.resultados({ ccId: qs(req, 'cc_id') || null, loteId: qs(req, 'lote_id') || null, limite: num(qs(req, 'n', 100), 100) }),
    tarjetas: checker.tarjetasSinVerificar(num(qs(req, 'n', 100), 100)),
  });
});

app.post('/api/admin/checker/lote', accesoGestion, csrf, (req, res) => {
  try {
    const loteId = Number(req.body?.lote_id);
    if (!loteId) throw new Error('falta lote_id');
    res.json(checker.encolarLote(loteId));
  } catch (e) { fallo(res, e); }
});

app.post('/api/admin/checker/procesar', accesoGestion, csrf, async (req, res) => {
  try { res.json({ ok: true, ...(await checker.procesar(num(req.body?.n, 10))) }); }
  catch (e) { fallo(res, e); }
});

app.post('/api/admin/checker/cc/:id', accesoGestion, csrf, (req, res) => {
  try {
    res.json(checker.marcarManual(Number(req.params.id), req.body?.estado, req.body?.motivo, usuarioIdDe(req)));
  } catch (e) { fallo(res, e); }
});

app.get('/api/admin/checker/resultados', accesoGestion, (req, res) => {
  res.json({ ok: true, resultados: checker.resultados({ ccId: qs(req, 'cc_id') || null, loteId: qs(req, 'lote_id') || null, limite: num(qs(req, 'n', 200), 200) }) });
});

app.get('/api/admin/lotes', accesoGestion, (req, res) => {
  const d = vendedores.migrar();
  res.json({ ok: true, lotes: d.prepare('SELECT * FROM lotes_cc ORDER BY id DESC LIMIT ?').all(num(qs(req, 'n', 100), 100)) });
});

/* ---------------------- Telegram: vinculacion de cuenta ------------------- */
app.get('/api/telegram/estado', acceso(), (req, res) => {
  res.json({ ok: true, ...vinculacion.estado(usuarioIdDe(req)) });
});

app.post('/api/telegram/vincular', acceso(), csrf, (req, res) => {
  res.status(201).json({ ok: true, ...vinculacion.generar(usuarioIdDe(req), req.body?.minutos) });
});

app.post('/api/telegram/desvincular', acceso(), csrf, (req, res) => {
  vinculacion.desvincular(usuarioIdDe(req));
  res.json({ ok: true });
});

const quien = (req) => ({ usuario: qs(req, 'usuario'), chat_id: qs(req, 'chat_id') });

app.get('/stock', soloLectura, envolver((req) => {
  const st = sStats();
  return { resumen: st.bins, porEstado: st.porEstado, total: st.total, ventas: st.ventas, alertas: sAlertas(num(qs(req, 'umbral', 2), 2)) };
}));

app.get('/stock/listado', soloLectura, envolver((req) => ({ texto: sListado({ refs: qs(req, 'refs') === '1' }) })));
app.get('/stock/saldeadas', soloLectura, async (req, res) => {
  try { res.json(await sSaldeadas({ todo: qs(req, 'todo') === '1' })); }
  catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});
/* Saldeada por número de posición (mismo número que muestra /saldeadas). */
app.get('/stock/saldeada/:n', soloLectura, (req, res) => {
  const item = saldeadaPorNumero(num(req.params.n, 0));
  if (!item) return res.status(404).json({ error: 'no_encontrada', n: num(req.params.n, 0) });
  const cc = sPorId(item.id);
  res.json({ ok: true, n: item.n, item, bloque: cc ? sBloqueDe(cc, item.n) : null, cc: cc || null });
});
/* Pedir la N: la envía y la marca VENDIDA (sale de la lista).
 * Si el número tiene 4+ dígitos y no es una posición, se busca por los
 * últimos 4 del PAN: es como se pide en el bot (la lista muestra la máscara). */
app.post('/stock/pedir', soloLectura, (req, res) => {
  const crudo = String(cuerpo(req, 'n') ?? '');
  const n = num(crudo, 0);
  let item = saldeadaPorNumero(n);
  if (!item) {
    const d = crudo.replace(/\D/g, '');
    if (d.length >= 4) item = saldeadasLista().find((x) => x.mask.slice(-4) === d.slice(-4)) || null;
  }
  if (!item) return res.status(404).json({ error: 'no_encontrada', n });
  const r = sVender({ refs: [String(item.numero)], usuario: cuerpo(req, 'usuario'), chat_id: cuerpo(req, 'chat_id'), comprador: cuerpo(req, 'comprador') });
  if (!r.codigo || !r.ccs.length) return res.status(409).json({ error: 'no_vendible', n });
  const bloque = sBloqueDe(r.ccs[0], item.n);
  res.json({ ok: true, n: item.n, codigo: r.codigo, bloque });
});
/* Si el cliente se queja: saca la CC (por posición N, ref o últimos dígitos) y
 * la manda a REVISION. Sin N: revisa la última tarjeta vendida por ese chat. */
app.post('/stock/revisar', soloLectura, (req, res) => {
  const n = num(cuerpo(req, 'n'), 0);
  const ref = cuerpo(req, 'ref');
  const chat = cuerpo(req, 'chat_id');
  let ccs = [];
  if (n) { const item = saldeadaPorNumero(n); if (item) ccs = [sPorId(item.id)].filter(Boolean); }
  else if (ref) ccs = sBuscar(String(ref));
  else if (chat) { const u = sUltimaVenta(chat); ccs = u ? [u] : []; }
  if (!ccs.length) return res.status(404).json({ error: 'no_encontrada' });
  const refs = ccs.map((c) => c.numero);
  const hechas = sRevisar(refs, cuerpo(req, 'usuario'), cuerpo(req, 'chat_id'));
  res.json({ ok: true, n: hechas.length });
});
app.get('/stock/stats', soloLectura, envolver(() => sStats()));
app.get('/stock/ventas', soloLectura, envolver((req) => ({ ventas: sVentas(num(qs(req, 'limite'), 50)) })));
app.get('/stock/alertas', soloLectura, envolver((req) => ({ alertas: sAlertas(num(qs(req, 'umbral', 2), 2)) })));
app.get('/stock/bin/:bin', soloLectura, envolver((req) => ({ bin: req.params.bin, texto: sListarBin(req.params.bin, { refs: true }) })));
app.get('/stock/cc/:ref', soloLectura, envolver((req) => ({ ccs: sBuscar(req.params.ref) })));
app.get('/stock/movs', soloLectura, envolver((req) => ({ movs: sUltimosMovs(num(qs(req, 'n', 50), 50)) })));
app.get('/stock/movs/:ref', soloLectura, envolver((req) => ({ movs: sMovs(req.params.ref) })));
app.get('/stock/porcodigo/:codigo', soloLectura, envolver((req) => ({ ccs: sPorCodigo(req.params.codigo) })));
app.get('/stock/precios', soloLectura, envolver(() => ({ precios: sPrecios() })));
app.get('/stock/precio', soloLectura, envolver((req) => sSetPrecio(qs(req, 'bin'), num(qs(req, 'valor', 0), 0), qs(req, 'moneda'))));
app.get('/stock/cargar', soloLectura, envolver((req) => sCargar(qs(req, 'texto', ''), { ...quien(req), etiqueta: qs(req, 'etiqueta') })));
app.post('/stock/cargar', soloLectura, envolver((req) => sCargar(String(req.body?.texto || qs(req, 'texto', '')), { ...quien(req), etiqueta: qs(req, 'etiqueta'), flexible: true })));
app.get('/stock/vender', soloLectura, envolver((req) => sVender({ ...quien(req), bin: qs(req, 'bin'), cantidad: num(qs(req, 'cantidad', 1), 1), modo: qs(req, 'modo'), refs: refsDe(qs(req, 'refs')), comprador: qs(req, 'comprador'), codigo: qs(req, 'codigo') })));
app.get('/stock/entrega', soloLectura, envolver(async (req) => {
  const r = await sEntrega({ ...quien(req), bin: qs(req, 'bin'), cantidad: num(qs(req, 'cantidad', 1), 1), modo: qs(req, 'modo'), refs: refsDe(qs(req, 'refs')), comprador: qs(req, 'comprador'), formato: qs(req, 'formato'), desde: num(qs(req, 'desde', 1), 1), saltar: num(qs(req, 'saltar', 0), 0) });
  return { codigo: r.codigo, n: r.ccs.length, texto: r.texto, refs: r.ccs.map((c) => c.ref) };
}));
app.get('/stock/dame', soloLectura, envolver(async (req) => {
  /* Entrega en vista: mismos datos que /stock/entrega pero la CC sigue DISPONIBLE.
   * `ref` = últimos 4 dígitos o el PAN completo. */
  const r = await sDame({ ...quien(req), bin: qs(req, 'bin'), consulta: qs(req, 'ref'), cantidad: num(qs(req, 'cantidad', 1), 1), modo: qs(req, 'modo'), refs: refsDe(qs(req, 'refs')), formato: qs(req, 'formato'), desde: num(qs(req, 'desde', 1), 1) });
  return { n: r.ccs.length, texto: r.texto, numeros: r.ccs.map((c) => c.numero) };
}));
app.get('/stock/reentrega', soloLectura, envolver(async (req) => {
  const r = await sReentrega(qs(req, 'codigo', ''), { formato: qs(req, 'formato'), desde: num(qs(req, 'desde', 1), 1) });
  if (!r) return { error: 'codigo no encontrado' };
  return { codigo: r.codigo, n: r.ccs.length, texto: r.texto };
}));
app.get('/stock/devolver', soloLectura, envolver((req) => ({ refs: sDevolver(refsDe(qs(req, 'refs')), qs(req, 'usuario'), qs(req, 'chat_id')) })));
app.get('/stock/baja', soloLectura, envolver((req) => ({ refs: sBaja(refsDe(qs(req, 'refs')), qs(req, 'usuario'), qs(req, 'chat_id'), qs(req, 'motivo')) })));
app.get('/stock/reservar', soloLectura, envolver((req) => sReservar(refsDe(qs(req, 'refs')), qs(req, 'quien'), num(qs(req, 'minutos', 15), 15), qs(req, 'usuario'), qs(req, 'chat_id'))));
app.get('/stock/expirar', soloLectura, envolver(() => ({ liberadas: sExpirar() })));
app.get('/stock/saldo', soloLectura, envolver((req) => sSetSaldo(qs(req, 'ref'), qs(req, 'disp'), qs(req, 'total'), qs(req, 'usuario'), qs(req, 'chat_id'))));
app.get('/stock/etiqueta', soloLectura, envolver((req) => sSetEtiqueta(qs(req, 'ref'), qs(req, 'valor'), qs(req, 'usuario'), qs(req, 'chat_id'))));
app.get('/stock/exportar', soloLectura, envolver((req) => ({ texto: sExportar({ formato: qs(req, 'formato', 'csv'), estado: qs(req, 'estado') }) })));
app.get('/stock/purgar', soloLectura, envolver((req) => sPurgar(num(qs(req, 'dias', 30), 30))));
app.get('/stock/backup', soloLectura, envolver(() => ({ archivo: sBackup() })));
app.get('/bininfo/:bin', soloLectura, async (req, res) => {
  try { res.json(await binLookup(req.params.bin, { forzar: qs(req, 'forzar') === '1' })); }
  catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

/* ------------------------------- PANEL WEB ------------------------------- */
import { consulta as panelConsulta, comprar as panelComprar, accion as panelAccion, pendientes as outboxPendientes, marcar as outboxMarcar, migrar as panelMigrar } from './lib/panel.js';

panelMigrar();

/* El panel de gestion es de admin/operador. El token de servicio sigue entrando. */
const accesoPanel = acceso(['admin', 'operador']);

app.get('/panel/datos', accesoPanel, async (req, res) => {
  try { res.json(await panelConsulta(req.query)); } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});
app.get('/panel/pedido', accesoPanel, (req, res) => {
  try { res.json(pedido.pedidoTexto({ filtro: qs(req, 'filtro'), ids: qs(req, 'ids') })); }
  catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});
app.get('/panel/accion', accesoPanel, envolver((req) => panelAccion({ ...req.query, refs: qs(req, 'refs') })));
app.post('/panel/comprar', accesoPanel, csrf, validar(panelComprarSchema), envolver((req) => panelComprar({
  refs: req.body?.refs || refsDe(qs(req, 'refs')),
    ids: req.body?.ids || qs(req, 'ids'),
  cantidad: num(req.body?.cantidad || qs(req, 'cantidad', 1), 1),
  bin: req.body?.bin || qs(req, 'bin'),
  comprador: req.body?.comprador || qs(req, 'comprador'),
  formato: req.body?.formato || qs(req, 'formato'),
  chat_id: req.body?.chat_id || qs(req, 'chat_id') || process.env.TELEGRAM_ALLOW,
  usuario: 'panel',
})));
app.get('/outbox/pendientes', soloLectura, (req, res) => res.json({ pendientes: outboxPendientes(qs(req, 'n')) }));
app.post('/outbox/marcar', soloLectura, (req, res) => res.json({ ok: outboxMarcar(req.body?.id, req.body?.error) }));
/* Assets de vendor: versionados por paquete, cache larga e immutable. */
app.use('/panel/vendor', express.static(path.join(RAIZ, 'panel', 'vendor'), {
  maxAge: '1y', immutable: true, fallthrough: true,
}));
/* Static del panel detras del login. login.html y tema.css son publicos. */
const PANEL_PUBLICOS = new Set(['/app.js', '/panel.css', '/login.html', '/tema.css', '/login.js', '/mi.js', '/admin.js', '/catalogo.js', '/registro.js', '/vendedores.js', '/tienda.js']);
app.use('/panel', (req, res, next) => {
  if (PANEL_PUBLICOS.has(req.path)) return next();
  /* Iconos de la marca y manifest: públicos (los necesita el login y el PWA). */
  if (req.path.startsWith('/icons/') || req.path === '/favicon.svg' || req.path === '/manifest.webmanifest') return next();
  /* Vendor: CSS/JS estáticos de terceros (MIT), sin datos ni endpoints. */
  if (req.path.startsWith('/vendor/')) return next();
  const ctx = contexto(req);
  if (!ctx) {
    if (req.method === 'GET' && req.accepts('html')) {
      return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    }
    return res.status(401).json({ error: 'no autorizado', login: '/login' });
  }
  if (ctx.tipo === 'sesion') {
    if (ctx.sesion.paso2fa) {
      return res.redirect('/login?paso=2fa');
    }
    if (debeConfigurar2fa(ctx)) {
      return res.redirect('/mi?setup=2fa');
    }
    if (!auth.puedePanel(ctx.rol)) {
      if (req.method === 'GET' && req.accepts('html')) return res.redirect('/mi');
      return res.status(403).json({ error: 'sin permiso', rol: ctx.rol });
    }
  }
  req.auth = ctx;
  next();
}, express.static(path.join(RAIZ, 'panel'), {
  extensions: ['html'],
  /* El resto del panel se revalida siempre (no cache agresivo). */
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
}));
import { movs as panelMovs } from './lib/panel.js';
app.get('/panel/movs', accesoPanel, envolver((req) => panelMovs({ n: num(qs(req, 'n', 100), 100) })));

/* ------------------------- PANEL: cargar tarjetas ------------------------- */
import { analizar as ccAnalizar, confirmar as ccConfirmar, lote as ccLote, exportar as ccExportar } from './lib/carga-cc.js';

app.post('/panel/cc/analizar', accesoPanel, csrf, validar(ccAnalizarSchema), (req, res) => {
  try {
    res.json(ccAnalizar(String(req.body?.texto || ''), {
      nombre: req.body?.nombre || null,
      archivo: req.body?.archivo || null,
      usuario: 'panel',
      reactivar: req.body?.reactivar === true,
    }));
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.post('/panel/cc/confirmar', accesoPanel, csrf, validar(ccConfirmarSchema), async (req, res) => {
  try {
    res.json(await ccConfirmar(String(req.body?.texto || ''), {
      nombre: req.body?.nombre || null,
      archivo: req.body?.archivo || null,
      usuario: 'panel',
      etiqueta: req.body?.etiqueta || null,
      maxBins: num(req.body?.maxBins, 20),
      reactivar: req.body?.reactivar === true,
    }));
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/panel/cc/lote/:id', accesoPanel, (req, res) => {
  try {
    const r = ccLote(req.params.id);
    if (!r) return res.status(404).json({ error: 'lote no encontrado' });
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.get('/panel/cc/export', accesoPanel, (req, res) => {
  try {
    const r = ccExportar(req.query.id);
    if (!r) return res.status(404).type('text/plain').send('lote no encontrado\n');
    res.setHeader('Content-Disposition', 'attachment; filename="' + r.nombre + '"');
    res.type('text/csv').send(r.texto);
  } catch (e) {
    res.status(500).type('text/plain').send('ERROR: ' + String(e?.message || e) + '\n');
  }
});
