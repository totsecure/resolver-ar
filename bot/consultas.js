/* consultas.js (bot) — bot Telegram solo de consultas (padron + ARGOS).
 * Token propio de BotFather, offset propio. No toca stock, ventas ni outbox:
 * solo escucha y despacha contra las funciones de bot/stock.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { manejarStock } from './stock.js';

const RAIZ = path.join(import.meta.dirname, '..');
const RUTA_OFFSET = path.join(RAIZ, 'datos', 'consultas-offset.json');
const RUTA_LOG = path.join(RAIZ, 'datos', 'consultas.log');

/* Las mismas que despacha manejarStock, menos las de inventario. */
const COMANDOS = new Set([
  'randomargos', 'random', 'info', 'cuit', 'ar', 'familia', 'domicilios',
  'fallecido', 'nosis', 'local', 'renaper', 'argos', 'estado', 'prewarm',
  'scoring', 'todo', 'fisc', 'fiscal', 'completo', 'score', 'bcra', 'situacion', 'pdf',
  'buscar', 'bus',
  'vehiculo', 'patente', 'auto', 'dom', 'limites', 'lim',
]);

/* La ayuda dice QUE ES cada cosa y DE DONDE SALE el dato. Sin lo segundo, un
 * "CUIL" o un "fallecido" no se sabe si es dato oficial o un cruce interno, y
 * el scoring depende de que el usuario lea bien de donde viene. */
const AYUDA = [
  '<b>COMO SE USA</b>',
  'En privado: mandá el DNI solo. Ej: <code>30123456</code>',
  'En <b>grupos</b> Telegram no entrega texto suelto: adelantá el / -> <code>/scoring 30123456</code> (el CUIL tambien sirve)',
  'Si no tenes el DNI, manda <b>apellido y nombre</b>: <code>PAPA CLAUDIO</code>',
  '',
  '<b>LO PRINCIPAL</b>',
  '/scoring &lt;dni&gt; - veredicto + situacion, cheques e historial del <b>BCRA oficial</b>. <b>Lo mas usado</b>',
  '  → Situacion 1-6 y deuda en bancos, del <b>BCRA</b> (Central de Deudores, oficial)',
  '/completo &lt;dni&gt; - todo junto: identidad, impositivo y scoring',
  '  → Identidad (RENAPER/ARGOS) + situacion AFIP + scoring BCRA',
  '/pdf &lt;dni&gt; - igual que /completo pero llega como <b>archivo</b>',
  '',
  '<b>IDENTIDAD</b> (fuente: RENAPER; si falla, padron AFIP)',
  '/buscar &lt;apellido nombre&gt; - busca el DNI de alguien (padron + NOSIS)',
  '/info &lt;dni&gt; - nombre, domicilio, nacimiento (padron)',
  '/renaper &lt;dni&gt; - datos crudos de RENAPER',
  '/cuit &lt;dni&gt; - CUIL de la persona',
  '/domicilios &lt;dni&gt; - todos los domicilios conocidos',
  '/familia &lt;dni&gt; - grupo familiar',
  '/fallecido &lt;dni&gt; - si figura fallecido',
  '',
  '<b>VEHICULOS</b> (fuente: DNRPA via ARGOS)',
  '/vehiculo &lt;patente&gt; - ficha del auto por dominio. Ej: <code>AB123CD</code>',
  '  → Marca, modelo, anio, titular/es con DNI y %, transferencias 2024-2025',
  '  → Permisos notariales de conducir (quien esta autorizado a manejarlo)',
  '  Tambien: /patente y /auto',
  '  OJO: la base esta INCOMPLETA. Que un dominio no aparezca NO',
  '  significa que el auto no exista. Con cedula o titulo se completa.',
  '',
  '<b>PLATA Y CREDITO</b>',
  '/scoring / /completo - situacion y deuda (<b>BCRA</b>, oficial)',
  '/ar &lt;dni&gt; - condicion impositiva: IVA, monotributo, ganancias (<b>AFIP</b>)',
  '/nosis &lt;dni&gt; - informe NOSIS: score y cheques (fuente privada, tarda)',
  '',
  '<b>VEREDICTO</b>',
  '🟩 EN REGLA - situacion 1-2, o sin deuda',
  '🟨 OJO - situacion 3-4, riesgo medio',
  '🟥 NO USABLE - situacion 5-6, riesgo alto',
  '⬜ SIN CHEQUEAR - la fuente no respondio',
  '',
  '<b>EXTRAS</b>',
  '/local &lt;dni&gt; - base local de ARGOS (GRATIS, siempre responde)',
  '  → No gasta cupo ni se pausa. Sirve cuando el resto esta frenado',
  '/randomargos [n] - N personas al azar de ARGOS (para probar)',
  '/random [n] - N personas al azar del padron',
  '/estado - estado del cache y las fuentes',
  '/limites - cupo de ARGOS que queda (minuto/hora/dia)',
].join('\n');

function log(msg) {
  try { fs.appendFileSync(RUTA_LOG, new Date().toISOString() + ' consultas ' + msg + '\n'); } catch (_) {}
}

function api(metodo, cuerpo) {
  const url = 'https://api.telegram.org/bot' + (process.env.TELEGRAM_TOKEN || '') + '/' + metodo;
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo || {}),
  }).then((r) => r.json()).catch(() => null);
}

const enviar = (chat, texto) =>
  api('sendMessage', { chat_id: chat, text: texto, parse_mode: 'HTML', disable_web_page_preview: true });

const dueños = () =>
  String(process.env.TELEGRAM_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean).map(Number);

function permitido(chat) {
  const lista = dueños();
  return lista.length === 0 || lista.includes(Number(chat));
}

/* Si TELEGRAM_GRUPO esta seteado, el bot solo vive en ese grupo: todo lo que
 * llegue de otro lado (privado incluido) se ignora en silencio. Adentro del
 * grupo puede consultar cualquiera, sin estar en TELEGRAM_ALLOW. */
const grupoPermitido = () =>
  String(process.env.TELEGRAM_GRUPO || '').split(',').map((s) => s.trim()).filter(Boolean).map(Number);

function filtrarOrigen(msg) {
  const chat = Number(msg.chat?.id);
  const grupos = grupoPermitido();
  if (!grupos.length) return null;              // sin TELEGRAM_GRUPO: modo viejo
  const esGrupo = chat < 0;
  /* Privado: pasa solo si el que escribe es de confianza (vos / autorizados). */
  if (!esGrupo) return (permitido(chat) || permitido(msg.from?.id)) ? null : 'ignorar';
  return grupos.includes(chat) ? null : 'ignorar';  // grupo distinto: ignorar
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function leerOffset() {
  try { return Number(JSON.parse(fs.readFileSync(RUTA_OFFSET, 'utf8')).offset) || 0; } catch (_) { return 0; }
}
function guardarOffset(n) {
  try { fs.writeFileSync(RUTA_OFFSET, JSON.stringify({ offset: n })); } catch (_) {}
}

/* --- Limites anti-spam -------------------------------------------------
 * El bot vive en un grupo: sin esto, alguien escribiendo rapido lo satura.
 * Dos capas:
 *   1) cooldown por usuario: un mensaje cada COOLDOWN_MS.
 *   2) tope de comandos en vuelo: si el server esta ocupado, no se encolan 50.
 *
 * El cooldown es CORTO a proposito: el scoring ahora responde en ~200ms, asi
 * que no hace falta esperar segundos entre dos DNIs. Ademas el aviso es la
 * unica senal de que el bot existe y esta vivo, y un "Espera un toque" por
 * cada mensaje llena el grupo de ruido. Con 1.2s el uso normal no lo toca. */
const COOLDOWN_MS = Number(process.env.LIMITE_COOLDOWN_MS || 1200);
const EN_VUELO_MAX = Number(process.env.LIMITE_EN_VUELO || 4);

let enVuelo = 0;
const ultimoDe = new Map(); // user id -> timestamp

/* Devuelve:
 *   texto  -> frenado, hay que mandar ese aviso
 *   ''     -> frenado, sin aviso (ya se aviso en esta rafaga)
 *   null   -> pasa
 */
function frenar(msg) {
  const uid = msg.from?.id || msg.chat?.id;
  const ahora = Date.now();
  const ult = ultimoDe.get(uid) || 0;
  const falta = COOLDOWN_MS - (ahora - ult);
  if (falta > 0) {
    /* Una rafaga de 10 mensajes manda UN aviso, no 10: solo avisa si venia
     * de estar quieto (el mensaje anterior fue hace mas de 1.2s). */
    /* Avisa solo si el que escribe viene de estar quieto: en una rafaga
     * seguida ya vio el aviso y repetirlo es ruido. NO se re-escribe
     * ultimoDe aca: si se re-escribiera, quien tipea mas rapido que el
     * cooldown correria la marca en cada mensaje y quedaria frenado SIEMPRE. */
    const avisar = ahora - ult > 1000;
    return avisar ? 'Espera ' + (falta / 1000).toFixed(1) + 's' : '';
  }
  ultimoDe.set(uid, ahora);
  if (enVuelo >= EN_VUELO_MAX) return 'Estoy ocupado, proba en unos segundos';
  return null;
}

export async function atender(msg) {
  const chat = msg.chat?.id;
  if (!chat) return;

  /* Modo grupo: fuera del grupo, silencio total (no manda "No autorizado"). */
  const ignorar = filtrarOrigen(msg);
  const enGrupo = Number(chat) < 0;
  const texto = typeof msg.text === 'string' ? msg.text.trim() : '';
  /* En grupos, SOLO comandos: el titular no quiere que el bot se meta en la
   * charla. DNI pelado, patente y texto libre siguen funcionando en privado. */
  if (enGrupo && !texto.startsWith('/')) return;
  /* DNI PELADO: si mandan solo el numero, se asume /scoring. Obligar a escribir
   * "/scoring 30123456" cuando el 95% de las consultas es eso hacia perder
   * tiempo y generar typos (y un comando mal escrito contestaba "desconocido"
   * en vez del dato). El numero es inequivoco: ningun comando es de 7-8 digitos. */
  const pelado = texto.match(/^(\d{7,8}|\d{11})$/);
  /* Texto libre: puede ser "PAPA CLAUDIO" o un celular. Antes se ignoraba en
   * silencio y el usuario no sabia si el bot estaba vivo. Ahora se rutea a
   * /buscar; si no hay resultados, /buscar explica que NOSIS busca por DNI y
   * apellido (no por telefono, que es la confusion tipica al pasar un celular). */
  /* PATENTE PELADA: los dominios son 3 letras + 3 digitos (ABC123) o
   * 2 letras + 3 digitos + 2 letras (AB123CD). Ningun apellido tiene esa forma
   * (a lo sumo 6 letras), asi que mandar "AB123CD" solo es inequivoco. */
  const patente = texto.match(/^([A-Za-z]{2,3}\d{3}[A-Za-z]{0,3})$/);
  const libre = !texto.startsWith('/') && !pelado && !patente && texto.length >= 4;
  if (!texto.startsWith('/') && !pelado && !patente && !libre) return;

  const m = pelado ? [texto, 'scoring', pelado[1]]
    : patente ? [texto, 'vehiculo', patente[1]]
    : libre ? [texto, 'buscar', texto]
    : texto.match(/^\/([a-z0-9_]+)(?:@\w+)?\s*([\s\S]*)$/i);
  if (!m) return;
  const cmd = m[1].toLowerCase();
  const args = m[2].trim() ? m[2].trim().split(/\s+/) : [];

  if (ignorar === 'ignorar') {
    log(`ignorado chat=${chat} from=${msg.from?.id ?? '?'} /${cmd}`);
    return;
  }

  /* En el grupo consulta cualquiera; en privado, solo los autorizados. */
  if (!enGrupo && !permitido(chat) && !permitido(msg.from?.id)) {
    /* En grupo el chat.id es negativo y no coincide con el del que escribe:
     * mostrar los dos para poder autorizar sin adivinar. */
    log(`rechazado chat=${chat} from=${msg.from?.id ?? '?'}`);
    await enviar(chat, 'No autorizado. chat id: <code>' + chat + '</code> / user id: <code>' + (msg.from?.id ?? '?') + '</code>');
    return;
  }

  if (cmd === 'start' || cmd === 'ayuda' || cmd === 'help') {
    log(`chat=${chat} /${cmd}`);
    await enviar(chat, AYUDA);
    return;
  }
  if (!COMANDOS.has(cmd)) {
    /* En grupos conviven varios bots: los comandos ajenos se ignoran en
     * silencio; la ayuda ante desconocidos queda solo para privado. */
    if (enGrupo) return;
    await enviar(chat, 'Comando desconocido: /' + cmd + '\n\n' + AYUDA);
    return;
  }

  /* Los comandos que no hacen trabajo pesado no se limitan: /ayuda siempre anda. */
  const aviso = frenar(msg);
  if (aviso !== null) {
    log(`frenado chat=${chat} from=${msg.from?.id ?? '?'} /${cmd}${aviso ? '' : ' (sin aviso)'}`);
    if (aviso) await enviar(chat, aviso);
    return;
  }

  log(`chat=${chat} /${cmd} ${args.join(' ')}${pelado ? ' (dni pelado)' : patente ? ' (patente pelada)' : libre ? ' (texto libre)' : ''}`);
  const t0 = Date.now();
  enVuelo++;
  try {
    await manejarStock(chat, cmd, args);
    log(`ok chat=${chat} /${cmd} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    ofrecerBotones(chat, cmd, args);
  } catch (e) {
    /* Sin esto, un fallo al responder quedaba invisible: el log mostraba el
     * comando recibido y nada mas, y parecia que el bot ignoraba al usuario. */
    log(`FALLO chat=${chat} /${cmd} ${((Date.now() - t0) / 1000).toFixed(1)}s: ${e?.message || e}`);
    await enviar(chat, 'Error en /' + cmd + ': ' + String(e?.message || e));
  } finally {
    enVuelo--;
  }
}

/* Botones post-ficha: un toque y el bot manda esa parte, sin reescribir el
 * comando con el DNI. La infra de callbacks ya existia en el bot de ventas;
 * aca la usamos para Familia / Domicilios / PDF / Renaper de un mismo DNI. */
const botonesFicha = (dni) => ({
  inline_keyboard: [
    [{ text: '\u{1F468}\u200D\u{1F469}\u200D\u{1F466} Familia', callback_data: 'mas|familia|' + dni },
     { text: '\u{1F3E0} Domicilios', callback_data: 'mas|domicilios|' + dni }],
    [{ text: '\u{1F4C4} PDF', callback_data: 'mas|pdf|' + dni },
     { text: '\u{1F5F3} Renaper', callback_data: 'mas|renaper|' + dni }],
  ],
});

const CMDS_BOTONES = new Set(['familia', 'domicilios', 'pdf', 'renaper']);

export async function atenderCallback(cb) {
  const data = String(cb.data || '');
  const chat = cb.message?.chat?.id;
  /* Siempre contestamos el callback: sin answer, Telegram deja el relojito
   * girando en el boton hasta que el usuario toca de nuevo. */
  api('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
  const m = data.match(/^mas\|([a-z]+)\|(\d{7,8})$/);
  if (!chat || !m) return;
  const cmd = m[1];
  if (!CMDS_BOTONES.has(cmd)) { await enviar(chat, 'Boton invalido.'); return; }
  if (!permitido(chat) && !permitido(cb.from?.id)) { await enviar(chat, 'No autorizado.'); return; }
  log(`chat=${chat} boton /${cmd} ${m[2]}`);
  const t0 = Date.now();
  enVuelo++;
  try {
    await manejarStock(chat, cmd, [m[2]]);
    log(`ok chat=${chat} boton /${cmd} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    log(`FALLO chat=${chat} boton /${cmd}: ${e?.message || e}`);
    await enviar(chat, 'Error en /' + cmd + ': ' + String(e?.message || e));
  } finally {
    enVuelo--;
  }
}

/* Tras /scoring, /completo o /ar con DNI: mensaje corto con los botones para
 * pedir el resto de la ficha con un toque. Solo si args[0] es un DNI. */
async function ofrecerBotones(chat, cmd, args) {
  try {
    if (!['scoring', 'completo', 'ar'].includes(cmd)) return;
    const dni = String(args[0] || '').replace(/\D/g, '');
    if (dni.length < 7) return;
    await api('sendMessage', { chat_id: chat, text: 'Mas de ' + dni + ':', reply_markup: botonesFicha(dni) });
  } catch (_) { /* best-effort: si falla, la respuesta principal ya salio */ }
}

async function iniciar() {
  if (!process.env.TELEGRAM_TOKEN) throw new Error('falta TELEGRAM_TOKEN');
  let offset = leerOffset();
  log(`arrancado pid=${process.pid} offset=${offset} permitidos=${dueños().join(',') || 'todos'} grupo=${grupoPermitido().join(',') || 'cualquiera'}`);

  /* Latido: el loop no loguea nada mientras nadie escribe, asi que un proceso
   * vivo pero trabado (deadlock) no dejaba rastro. Una linea cada 30s le da al
   * vigilar.sh externo una senal de frescura del log para detectar el cuelgue. */
  setInterval(() => log('latido'), 30000);
  /* Tormenta 409: un 409 aislado es normal (a veces sondeamos a mano), pero
   * 3 en 5 minutos significa que hay OTRO poller peleando el token y el bot
   * queda mudo. Salimos con exit(1): systemd (Restart=always) nos levanta en
   * 5s con un solo poller. Ya paso 3 veces; cada vez fue intervencion manual. */
  let errores409 = [];
  for (;;) {
    const j = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
    if (!j || !j.ok) {
      if (j && j.error_code === 409) {
        const ahora = Date.now();
        errores409 = errores409.filter((t) => ahora - t < 5 * 60 * 1000);
        errores409.push(ahora);
        log('ERROR 409: otro poller con el mismo token (' + errores409.length + ' en 5 min)');
        if (errores409.length >= 3) {
          log('tormenta 409: salgo para que systemd me reinicie limpio');
          process.exit(1);
        }
      }
      else if (j) log('ERROR getUpdates: ' + (j.description || j.error_code));
      await sleep(5000);
      continue;
    }
    errores409 = [];
    for (const up of j.result || []) {
      offset = up.update_id + 1;
      guardarOffset(offset);
      /* Sin await: un comando lento (scoring tarda segundos) no bloquea los
       * siguientes, y un cuelgue ya no deja mudo a todo el bot. */
      if (up.callback_query) {
        atenderCallback(up.callback_query).catch((e) => log('ERROR callback: ' + (e?.message || e)));
        continue;
      }
      atender(up.message || {}).catch((e) => log('ERROR atender: ' + (e?.message || e)));
    }
  }
}

/* Red de seguridad: una promesa suelta o un throw fuera de contexto mataban el
 * bot sin dejar rastro en el log. Logueamos para que se vea, y seguimos vivos. */
process.on('unhandledRejection', (e) => log('ERROR promesa suelta: ' + (e?.message || e)));
process.on('uncaughtException', (e) => log('ERROR no capturado: ' + (e?.message || e)));

const esMain = process.argv[1]
  && import.meta.url === (await import('node:url')).pathToFileURL(path.resolve(process.argv[1])).href;

if (esMain) iniciar().catch((e) => { log('ERROR fatal: ' + (e?.message || e)); process.exit(1); });
