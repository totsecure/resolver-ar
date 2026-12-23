/* stock.js (bot) — comandos de inventario de CC para Telegram.
 * Habla con el server local por HTTP con token: no abre la base.
 */
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

const RUTA_LOG = path.join(import.meta.dirname, '..', 'datos', 'bot.log');

function log(msg) {
  try { fs.appendFileSync(RUTA_LOG, new Date().toISOString() + ' stock ' + msg + '\n'); } catch (_) {}
}

const baseUrl = () => process.env.RESOLVER_URL || ('http://127.0.1:' + (process.env.PORT || 3001));

async function pedir(ruta, params = {}, cuerpo = null) {
  const q = new URLSearchParams({ token: process.env.RESOLVER_TOKEN || '', ...params });
  const opciones = { method: cuerpo ? 'POST' : 'GET' };
  if (cuerpo) {
    opciones.headers = { 'content-type': 'application/json' };
    opciones.body = JSON.stringify(cuerpo);
  }
  const r = await fetch(baseUrl() + ruta + '?' + q, opciones);
  const texto = await r.text();
  try { return JSON.parse(texto); } catch (_) { return { error: texto.slice(0, 300) }; }
}

async function api(metodo, params) {
  const r = await fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_TOKEN + '/' + metodo, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error('telegram ' + metodo + ' ' + (j?.description || r.status));
  return j.result;
}

const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const enviar = (chat, texto, extra = {}) => api('sendMessage', { chat_id: chat, text: texto, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
async function enviarDoc(chat, nombre, contenido, caption = '') {
  const form = new FormData();
  form.append('chat_id', String(chat));
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([contenido], { type: 'text/plain; charset=utf-8' }), nombre);
  const r = await pedirTelegram('https://api.telegram.org/bot' + process.env.TELEGRAM_TOKEN + '/sendDocument', { method: 'POST', body: form });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error('sendDocument ' + (j?.description || r.status));
}

/* El veredicto (EN REGLA / OJO / NO USABLE) viene marcado como 'VEREDICTO: ...'
 * y lo pasamos al tope del informe, con una barra de color. Adentro del <pre>
 * no se puede poner HTML, y el color real en Telegram se consigue con los
 * emojis de color: el texto no tiene color propio. */
function pintarVeredicto(lineas) {
  const resto = [];
  let ver = null;
  for (const l of lineas) {
    const m = /^VEREDICTO:\s*(.+)$/.exec(l.trim());
    if (m && !ver) { ver = m[1].trim(); continue; }
    resto.push(l);
  }
  if (!ver) return { resto };
  const emo = (ver.match(/[\u{1F7E9}\u{1F7E8}\u{1F7E5}\u{2B1C}]/u) || [''])[0] || '⬜';
  const barra = emo.repeat(9);
  const titulo = ver.replace(new RegExp('^' + emo + '\\s*', 'u'), '');
  const cab = '<b>' + esc(barra) + '\n' + esc(emo + ' ' + titulo) + '\n' + esc(barra) + '</b>';
  while (resto.length && !resto[0].trim()) resto.shift();
  return { cab, resto };
}

/* El veredicto va arriba y a lo ancho, adentro del MISMO <pre>: antes salia en
 * mensajes aparte y en un grupo se veia como spam. Adentro del <pre> no hay
 * HTML, asi que la barra se arma con el emoji repetido (el color en Telegram
 * lo da el emoji; el texto no tiene color propio). */
async function enviarPre(chat, texto) {
  const { cab, resto: lineas } = pintarVeredicto(String(texto === null || texto === undefined ? '' : texto).split('\n'));
  /* cab viene como '<b>barra\ntitulo\nbarra</b>': la paso a texto pelado. */
  const primeras = cab
    ? cab.replace(/^<b>|<\/b>$/g, '').split('\n').filter((l) => l.trim()).map((l) => esc(l))
    : [];
  const cuerpo = primeras.length ? [...primeras, '', ...lineas] : lineas;
  let parte = '';
  for (const l of cuerpo) {
    const cand = parte ? parte + '\n' + l : l;
    if (cand.length > 3500 && parte) { await enviar(chat, '<pre>' + esc(parte) + '</pre>'); parte = l; }
    else parte = cand;
  }
  if (parte.trim()) await enviar(chat, '<pre>' + esc(parte) + '</pre>');
}

function fechaArchivo() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function aliasDe(chatId) {
  const lista = String(process.env.TELEGRAM_VENDEDORES || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const par of lista) {
    const i = par.indexOf(':');
    if (i === -1) continue;
    if (par.slice(0, i).trim() === String(chatId)) return par.slice(i + 1).trim() || 'vendedor';
  }
  if (String(process.env.TELEGRAM_ADMIN || '') === String(chatId)) return 'admin';
  return 'chat' + chatId;
}

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
export const refsDe = (args) => args.join(' ').split(/[,\s]+/).filter(Boolean);
const umbral = () => num(process.env.STOCK_UMBRAL, 2);

function avisoBajo(j) {
  const al = (j && j.alertas) || [];
  return al.length ? 'Stock bajo: ' + al.map((a) => a.bin + '(' + a.n + ')').join(' ') : '';
}
async function cmdCargar(chat, args, payload, quien) {
  const texto = String(payload || '').trim();
  if (!texto) {
    await enviar(chat, 'Uso: pegá las líneas junto al comando, o mandá el .txt con la leyenda <code>/cargar</code>.');
    return;
  }
  const etiqueta = args.join(' ').trim() || undefined;
  const r = await pedir('/stock/cargar', {}, { texto, etiqueta, usuario: quien, chat_id: String(chat) });
  if (r.error) { await enviar(chat, 'Error: ' + esc(r.error)); return; }
  const dups = (r.duplicadas || []).length;
  const inv = (r.invalidas || []).length;
  log('cargar chat=' + chat + ' nuevas=' + r.nuevas + ' dups=' + dups + ' inv=' + inv);
  await enviar(chat, 'Cargadas <b>' + r.nuevas + '</b>' + (dups ? ' · ya estaban ' + dups : '') + (inv ? ' · inválidas ' + inv : '') + (etiqueta ? ' · etiqueta ' + esc(etiqueta) : ''));
  if (r.avisos.length) await enviarPre(chat, 'AVISOS largo: ' + r.avisos.map(function(x){return x.numero + ' ' + x.motivo}).join(' ')); if (inv) await enviarPre(chat, 'INVALIDAS\n' + r.invalidas.map((i) => i.numero + ' ' + i.motivo).join('\n'));
}

async function cmdStock(chat) {
  const j = await pedir('/stock', { umbral: String(umbral()) });
  if (j.error) { await enviar(chat, 'Error: ' + esc(j.error)); return; }
  const lineas = (j.resumen || []).map((b) => b.bin + ' ' + (b.etiqueta || '') + ' disp ' + b.disp + ' res ' + b.res + ' vend ' + b.vend + ' baja ' + b.baja + ' saldo ' + (b.saldo || 0));
  await enviarPre(chat, 'STOCK por BIN\n' + (lineas.join('\n') || '(vacio)') + '\n\ntotal ' + j.total + ' · ventas ' + j.ventas);
  const a = avisoBajo(j);
  if (a) await enviar(chat, esc(a));
}

async function cmdBin(chat, args) {
  const bin = String(args[0] || '').replace(/\D/g, '');
  if (!bin) { await enviar(chat, 'Uso: /bin 516585'); return; }
  const j = await pedir('/stock/bin/' + bin);
  if (!j.texto) { await enviar(chat, 'Sin disponibles para BIN ' + bin); return; }
  if (j.texto.length < 3400) await enviarPre(chat, j.texto);
  else await enviarDoc(chat, 'bin-' + bin + '-' + fechaArchivo() + '.txt', j.texto + '\n', 'BIN ' + bin);
  const info = await pedir('/bininfo/' + bin);
  const desc = [info.marca, info.tipo, info.banco, info.pais].filter(Boolean).join(' · ');
  if (desc) await enviar(chat, 'BIN ' + bin + ': ' + esc(desc));
}

async function cmdSaldeadas(chat, args) {
  const todo = (args || []).some((x) => String(x).toLowerCase() === 'todo');
  const j = await pedir('/stock/saldeadas', todo ? { todo: '1' } : {});
  const texto = (j && j.texto) || '';
  if (!texto || /^Sin stock disponible/.test(texto)) { await enviar(chat, 'No hay saldeadas disponibles.'); return; }
  if (texto.length < 3400) await enviarPre(chat, texto);
  else await enviarDoc(chat, 'saldeadas-' + fechaArchivo() + '.txt', texto + '\n', 'Saldeadas');
}

/* /pedir N — envía la tarjeta N (igual que /saldeadas) completa y la marca VENDIDA.
 * N también puede ser los últimos 4 del PAN (como se ve en la lista). */
async function cmdPedir(chat, args, quien) {
  const primero = String((args || [])[0] || '').trim();
  /* /pedir sin número (o "saldeadas"): lista como /saldeadas. */
  if (!/^\d+$/.test(primero)) return cmdSaldeadas(chat, args);
  const n = Number(primero);
  if (!Number.isFinite(n) || n < 1) { await enviar(chat, 'Uso: /pedir <numero>  (mirá la lista con /saldeadas)'); return; }
  const j = await pedir('/stock/pedir', {}, { n: String(n), usuario: quien, chat_id: String(chat), comprador: '' });
  if (j && j.error === 'no_encontrada') {
    const que = primero.length >= 4 ? 'ninguna tarjeta terminada en ' + primero : 'la #' + n;
    await enviar(chat, 'No existe ' + esc(que) + '. Mirá /saldeadas.');
    return;
  }
  if (j && j.error) { await enviar(chat, 'No se pudo pedir la ' + esc(primero) + ': ' + esc(j.error)); return; }
  const ok = Number(j.n) || n;
  await enviarDoc(chat, 'tarjeta-' + ok + '.txt', (j.bloque || '') + '\n', 'Venta ' + (j.codigo || ''));
  await enviar(chat, '✅ #' + ok + ' enviada y marcada <b>VENDIDA</b>' + (j.codigo ? ' (' + esc(j.codigo) + ')' : '') +
    '.\nEl cliente tiene 5 min para chequear.\nSi se queja: /revisar ' + ok + ' (o solo /revisar dentro de los 5 min).\nSi está OK: no hacés nada.');
}

/* /revisar [N] — el cliente se quejó: la saca de la venta y la manda a REVISION.
 * Sin N, revisa la última tarjeta vendida por este chat (ventana de 5 min). */
async function cmdRevisar(chat, args, quien) {
  const arg = String((args || [])[0] || '').trim();
  const cuerpo = { usuario: quien, chat_id: String(chat) };
  if (/^\d+$/.test(arg)) cuerpo.n = arg;
  else if (arg) cuerpo.ref = arg;
  const j = await pedir('/stock/revisar', {}, cuerpo);
  if (j && j.error === 'no_encontrada') { await enviar(chat, 'No encontré la tarjeta (poné el número o /saldeadas).'); return; }
  if (j && j.error) { await enviar(chat, 'No se pudo enviar a revisión: ' + esc(j.error)); return; }
  await enviar(chat, '🔎 ' + (cuerpo.n ? '#' + cuerpo.n + ' ' : '') + 'enviada a REVISION (salida de la venta). La revisás en la web.');
}

async function cmdFull(chat) {
  const j = await pedir('/stock/listado', { refs: '1' });
  if (!j.texto) { await enviar(chat, 'No hay CC disponibles.'); return; }
  if (j.texto.length < 3400) await enviarPre(chat, j.texto);
  else await enviarDoc(chat, 'stock-' + fechaArchivo() + '.txt', j.texto + '\n', 'Stock disponible (con #ref)');
}
async function cmdCc(chat, args) {
  const ref = args[0];
  if (!ref) { await enviar(chat, 'Uso: /cc <ref|numero|ultimos4>'); return; }
  const j = await pedir('/stock/cc/' + encodeURIComponent(ref));
  if (!j.ccs || !j.ccs.length) { await enviar(chat, 'No encontrada.'); return; }
  const lineas = j.ccs.map((x) => '#' + x.ref + ' ' + x.numero + ' ' + x.mes + '/' + x.anio + ' ' + x.cvv + ' · ' + x.estado + ' · ' + x.etiqueta + ' · ' + (x.saldo_disp || '-') + '/' + (x.saldo_total || '-') + (x.codigo_venta ? ' · ' + x.codigo_venta + ' ' + (x.vendido_a || '') : ''));
  await enviarPre(chat, lineas.join('\n'));
}

async function cmdMovs(chat, args) {
  const j = args[0] ? await pedir('/stock/movs/' + encodeURIComponent(args[0])) : await pedir('/stock/movs', { n: '40' });
  const lineas = [];
  const bloques = (j.movs || []).filter((m) => m && m.cc);
  if (bloques.length) {
    for (const b of bloques) for (const m of b.movs) lineas.push('#' + b.cc.ref + ' ' + String(m.fecha).slice(0, 16) + ' ' + m.accion + ' ' + (m.usuario || '') + ' ' + (m.detalle || ''));
  } else {
    for (const m of j.movs || []) lineas.push('#' + m.ref + ' ' + String(m.fecha).slice(0, 16) + ' ' + m.accion + ' ' + (m.usuario || '') + ' ' + (m.detalle || ''));
  }
  await enviarPre(chat, lineas.length ? lineas.join('\n') : 'sin movimientos');
}

async function cmdEntrega(chat, args, quien, esVenta) {
  /* La venta tambien sale en bloques: los datos del titular arriba y la
   * tarjeta abajo (igual que /pedir). 'compacto' queda a pedido. */
  const formato = args.find((a) => /^(bloques|compacto|listado)$/.test(a)) || 'bloques';
  const bin = args.find((a) => /^\d{6}$/.test(a)) || undefined;
  const cantidad = num(args.find((a) => /^\d{1,3}$/.test(a)), 1);
  const comprador = args.filter((a) => !/^\d+$/.test(a) && !/^(bloques|compacto|listado)$/.test(a)).join(' ').trim() || undefined;
  const j = await pedir('/stock/entrega', { bin, cantidad: String(cantidad), comprador, formato, usuario: quien, chat_id: String(chat), desde: '1' });
  if (j.error) { await enviar(chat, 'Error: ' + esc(j.error)); return; }
  if (!j.codigo) { await enviar(chat, 'No hay CC disponibles' + (bin ? ' en ' + bin : '') + '.'); return; }
  log('entrega chat=' + chat + ' codigo=' + j.codigo + ' n=' + j.n + ' formato=' + formato);
  if (formato !== 'bloques' && j.texto.length < 3800) await enviarPre(chat, j.texto);
  else await enviarDoc(chat, 'venta_' + j.codigo + '_completo.txt', j.texto + '\n', 'Entrega ' + j.codigo + ' · ' + j.n + ' CC');
  await enviar(chat, 'Código <b>' + esc(j.codigo) + '</b> · ' + j.n + ' CC' + (comprador ? ' → ' + esc(comprador) : ''));
  const st = await pedir('/stock', { umbral: String(umbral()) });
  const a = avisoBajo(st);
  if (a) await enviar(chat, esc(a));
}

async function cmdDame(chat, args, quien) {
  /* /dame [bin|ultimos4] [n] - entrega los datos SIN marcar la CC VENDIDA.
   * Sólo para ver/adelantar; la venta sigue siendo /pedir, /vender o /entrega. */
  const a0 = String((args || [])[0] || '').trim();
  const a1 = String((args || [])[1] || '').trim();
  const p = { cantidad: /^\d{1,3}$/.test(a1) ? a1 : '1', usuario: quien, chat_id: String(chat), desde: '1' };
  if (/^\d{5,8}$/.test(a0)) p.bin = a0;
  else if (/^\d{13,}$/.test(a0)) p.refs = a0;
  else if (/^\d{1,4}$/.test(a0)) p.ref = a0;
  const j = await pedir('/stock/dame', p);
  if (j.error) { await enviar(chat, 'Error: ' + esc(j.error)); return; }
  if (!j.n) { await enviar(chat, 'No hay CC disponibles' + (a0 ? ' para ' + esc(a0) : '') + '.'); return; }
  log('dame chat=' + chat + ' n=' + j.n);
  await enviarDoc(chat, 'datos_' + j.numeros[0] + '.txt', j.texto + '\n', 'Datos de ' + j.n + ' CC (siguen disponibles)');
  const masc = j.numeros.map((n) => '····' + String(n).slice(-4)).join(', ');
  await enviar(chat, 'Datos de <b>' + esc(masc) + '</b>. Siguen <b>DISPONIBLES</b>: para venderlas usá /pedir ' + esc(String(j.numeros[0]).slice(-4)) + '.');
}

async function cmdReentrega(chat, args) {
  if (!args[0]) { await enviar(chat, 'Uso: /reentrega V-20261022-001 [bloques|compacto]'); return; }
  const formato = args.find((a) => /^(bloques|compacto|listado)$/.test(a)) || 'bloques';
  const j = await pedir('/stock/reentrega', { codigo: args[0], formato });
  if (!j.codigo) { await enviar(chat, 'Código no encontrado.'); return; }
  if (formato !== 'bloques' && j.texto.length < 3800) await enviarPre(chat, j.texto);
  else await enviarDoc(chat, 'venta_' + j.codigo + '_completo.txt', j.texto + '\n', 'Reentrega ' + j.codigo + ' · ' + j.n + ' CC');
}

async function cmdDevolver(chat, args, quien) {
  const refs = refsDe(args);
  if (!refs.length) { await enviar(chat, 'Uso: /devolver 12 15 22'); return; }
  const j = await pedir('/stock/devolver', { refs: refs.join(','), usuario: quien, chat_id: String(chat) });
  const hechas = j.refs || [];
  await enviar(chat, hechas.length ? 'Devueltas a disponible: ' + esc(hechas.join(' ')) : 'Ninguna estaba VENDIDA.');
}

async function cmdBaja(chat, args, quien) {
  const refs = refsDe(args);
  if (!refs.length) { await enviar(chat, 'Uso: /baja 12 15'); return; }
  const j = await pedir('/stock/baja', { refs: refs.join(','), usuario: quien, chat_id: String(chat) });
  const hechas = j.refs || [];
  await enviar(chat, hechas.length ? 'Dadas de baja: ' + esc(hechas.join(' ')) : 'Nada para dar de baja.');
}

async function cmdReservar(chat, args, quien) {
  const minutos = num(args[0], 30);
  const refs = refsDe(args.slice(1));
  if (!refs.length) { await enviar(chat, 'Uso: /reservar <minutos> <refs...>'); return; }
  const j = await pedir('/stock/reservar', { refs: refs.join(','), quien, minutos: String(minutos), usuario: quien, chat_id: String(chat) });
  await enviar(chat, 'Reservadas ' + (j.refs || []).length + ' hasta ' + String(j.hasta || '').slice(11, 16) + ' UTC');
}

async function cmdExpirar(chat) {
  const j = await pedir('/stock/expirar');
  await enviar(chat, 'Reservas vencidas liberadas: ' + (j.liberadas || []).length);
}
async function cmdSaldo(chat, args, quien) {
  const ref = args[0];
  if (!ref || !args[1]) { await enviar(chat, 'Uso: /saldo &lt;ref&gt; <disponible> [total]'); return; }
  const j = await pedir('/stock/saldo', { ref, disp: args[1], total: args[2] || args[1], usuario: quien, chat_id: String(chat) });
  if (!j || j.error) { await enviar(chat, 'Error: ' + esc(j?.error || 'no encontrada')); return; }
  await enviar(chat, '#' + j.ref + ' saldo actualizado: ' + j.disp + '/' + j.total);
}

async function cmdEtiqueta(chat, args, quien) {
  const ref = args[0];
  const valor = args.slice(1).join(' ').trim();
  if (!ref || !valor) { await enviar(chat, 'Uso: /etiqueta &lt;ref&gt; <texto>'); return; }
  const j = await pedir('/stock/etiqueta', { ref, valor, usuario: quien, chat_id: String(chat) });
  if (!j || j.error) { await enviar(chat, 'Error: ' + esc(j?.error || 'no encontrada')); return; }
  await enviar(chat, '#' + j.ref + ' etiqueta: ' + esc(j.etiqueta));
}

async function cmdPrecio(chat, args) {
  const bin = String(args[0] || '').replace(/\D/g, '');
  const valor = num(args[1], null);
  if (!bin || valor === null) { await enviar(chat, 'Uso: /precio 516585 3500'); return; }
  const j = await pedir('/stock/precio', { bin, valor: String(valor) });
  await enviar(chat, 'Precio BIN ' + bin + ': ' + (j.precio || valor));
}

async function cmdPrecios(chat) {
  const j = await pedir('/stock/precios');
  const lineas = (j.precios || []).map((p) => p.bin + ' = ' + p.precio + ' ' + (p.moneda || ''));
  await enviarPre(chat, lineas.length ? lineas.join('\n') : 'sin precios cargados');
}

async function cmdExportar(chat, args) {
  const formato = args[0] === 'txt' ? 'txt' : 'csv';
  const estado = args.map((a) => a.toUpperCase()).find((a) => ['DISPONIBLE', 'RESERVADA', 'VENDIDA', 'BAJA'].includes(a));
  const j = await pedir('/stock/exportar', { formato, estado });
  if (j.texto.length < 3400) await enviarPre(chat, j.texto);
  else await enviarDoc(chat, 'stock-' + fechaArchivo() + '.txt', j.texto + '\n', 'Stock disponible (con #ref)');
}

async function cmdAlertas(chat) {
  const j = await pedir('/stock/alertas', { umbral: String(umbral()) });
  const al = j.alertas || [];
  await enviar(chat, al.length ? 'Stock bajo: ' + al.map((a) => a.bin + '(' + a.n + ')').join(' ') : 'Sin alertas (umbral ' + umbral() + ')');
}

async function cmdStats(chat) {
  const j = await pedir('/stock/stats');
  const lineas = (j.porEstado || []).map((e) => e.estado + ': ' + e.n + ' · saldo ' + (e.saldo || 0));
  await enviarPre(chat, 'Total ' + j.total + ' · ventas ' + j.ventas + '\n' + lineas.join('\n'));
}

/* Historial de ventas agrupado por código (con totales). */
async function cmdVentas(chat, args) {
  const j = await pedir('/stock/ventas', { limite: String(num(args[0], 50)) });
  const vs = (j && j.ventas) || [];
  if (!vs.length) { await enviar(chat, 'Todavía no hay ventas.'); return; }
  let total = 0;
  const lineas = vs.map((v) => {
    const s = Number(v.saldo) || 0;
    total += s;
    const f = String(v.fecha || '').slice(0, 16).replace('T', ' ');
    return f + ' · ' + v.codigo + ' · ' + v.n + ' tarj.' + (s ? ' · ' + s : '') + (v.comprador ? ' · ' + v.comprador : '');
  });
  await enviarPre(chat, 'Ventas (' + vs.length + ')' + (total ? ' · saldo ' + total : '') + '\n' + lineas.join('\n'));
}

/* Cancela las confirmaciones pendientes de ESTE chat. */
async function cmdCancel(chat) {
  let n = 0;
  for (const [id, p] of pendientes) {
    if (String(p.chat) === String(chat)) { pendientes.delete(id); n++; }
  }
  await enviar(chat, n ? 'Canceladas ' + n + ' operaciones pendientes.' : 'No hay ninguna operación pendiente.');
}

async function cmdBackup(chat) {
  const j = await pedir('/stock/backup');
  await enviar(chat, 'Backup: <code>' + esc(j.archivo) + '</code>');
}

async function cmdPurgar(chat, args) {
  const dias = num(args[0], 30);
  const j = await pedir('/stock/purgar', { dias: String(dias) });
  await enviar(chat, 'Archivadas ' + j.archivadas + ' vendidas' + (j.archivo ? ' en ' + esc(j.archivo) : ''));
}


/* === informes (ARGOS) === */

/* Al chat no le nombramos el backend: ARGOS_DNI -> DNI. */
const fuente = (v) => String(v || '').replace(/^ARGOS_/, '');

async function cmdLocal(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /local 30756789'); return; }
  const j = await pedir('/argos/local/' + dni, { forzar: '1' });
  if (!j || !j.fuente || j.fuente === 'AUSENTE') { await enviar(chat, 'Sin datos en base local.'); return; }
  const L = ['BASE LOCAL - ' + (j.nombreCompleto || dni)];
  for (const k of [['DNI',dni],['DIRECCION',j.direccion],['CIUDAD',j.ciudad],['PROVINCIA',j.provincia],['CP',j.cpostal],['MAIL',j.mail],['TEL',j.telefono],['FUENTE',fuente(j.fuente)]]) if (k[1]) L.push(k[0] + ' ' + k[1]);
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdRenaper(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /renaper 30756789'); return; }
  const j = await pedir('/argos/renaper/' + dni, { forzar: '1' });
  if (!j || !j.fuente || j.fuente === 'AUSENTE') { await enviar(chat, 'RENAPER sin datos.'); return; }
  const L = ['RENAPER - ' + (j.nombreCompleto || dni)];
  for (const k of [['NRO TRAMITE',j.nroTramite],['FECHA NAC',j.fechaNac],['CUIL',j.cuit],['DIRECCION',j.direccion],['CP',j.cpostal],['EMISION',j.emision],['VENCIM.',j.vencimiento]]) if (k[1]) L.push(k[0] + ' ' + k[1]);
  L.push('FALLECIDO ' + (j.fallecido ? 'SI' : 'NO'));
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdCache(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /cache 30756789'); return; }
  const j = await pedir('/argos/cache/' + dni);
  if (!j || !j.fuente || j.fuente === 'AUSENTE') { await enviar(chat, 'Sin cache para ese DNI.'); return; }
  const L = ['CACHE - ' + (j.nombreCompleto || dni)];
  for (const k of [['DNI',dni],['FUENTE',fuente(j.fuente)],['DIRECCION',j.direccion],['TRAMITE',j.nroTramite]]) if (k[1]) L.push(k[0] + ' ' + k[1]);
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

/* Estado de los cupos de ARGOS. Los numeros salen del server (que es el que
 * realmente cuenta), no de una copia local. Reglas: pool de 10 IPs, 15/min,
 * 100/h, 500/dia, nosis 3/min. */
async function cmdLimites(chat) {
  const j = await pedir('/argos/limites');
  const L = ['CUPOS ARGOS (pool 10 IPs)'];
  const fila = (n, x) => { if (x) L.push(n + ': ' + x.usados + '/' + x.max); };
  fila('por minuto ', j && j.minuto);
  fila('por hora   ', j && j.hora);
  fila('por dia    ', j && j.dia);
  fila('nosis/min  ', j && j.nosis);
  if (j && j.bloqueados && j.bloqueados.length) {
    for (const b of j.bloqueados) L.push('PAUSADO ' + b.ruta + ' ' + b.minutos + 'm');
  } else {
    L.push('sin pausas activas');
  }
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdAr(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /ar 30756789'); return; }
  const j = await pedir('/argos/' + dni, { forzar: '1' });
  if (!j || !j.fuente || j.fuente === 'AUSENTE') { await enviar(chat, 'Sin datos: ' + esc(j && j.motivo || 'desconocido')); return; }
  const L = ['INFORME - ' + (j.nombreCompleto || dni)];
  L.push('DNI ' + dni);
  const sexoTxt = j.sexo ? j.sexo + (j.sexoFuente ? ' (' + j.sexoFuente + ')' : '') : null;
  for (const k of [['NRO TRAMITE',j.nroTramite],['FECHA NAC',j.fechaNac],['EDAD',j.edad],['CUIL',j.cuit],['SEXO',sexoTxt],['MAIL',j.mail],['TELEFONO',j.telefono],['DIRECCION',j.direccion],['CIUDAD',j.ciudad],['PROVINCIA',j.provincia],['CP',j.cpostal],['BARRIO',j.barrio],['EMISION',j.emision],['VENCIM.',j.vencimiento],['EJEMPLAR',j.ejemplar],['ID CIUD.',j.idCiudadano],['SIGNO',j.signo]]) {
    if (k[1]) L.push(k[0] + ' ' + k[1]);
  }
  L.push('FALLECIDO ' + (j.fallecido ? 'SI' : 'NO') + (j.infoFallecimiento ? ' - ' + j.infoFallecimiento : ''));
  L.push('FUENTE ' + (fuente(j.fuente) || '-'));
  if (Array.isArray(j.domicilios) && j.domicilios.length) L.push('DOMICILIOS HIST.: ' + j.domicilios.join(' | '));
  if (Array.isArray(j.familia) && j.familia.length) {
    L.push('FAMILIA:');
    for (const f of j.familia) L.push('- ' + (f.nombre || '') + ' DNI ' + (f.dni || '-') + (f.edad ? ' (' + f.edad + ')' : '') + (f.parentesco ? ' [' + f.parentesco + ']' : ''));
  }
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdDomicilios(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /domicilios 30756789'); return; }
  const j = await pedir('/argos/' + dni, { forzar: '1' });
  const d = (j && Array.isArray(j.domicilios)) ? j.domicilios : [];
  if (!d.length) { await enviar(chat, 'Sin domicilios registrados.'); return; }
  const L = ['DOMICILIOS - ' + (j.nombreCompleto || dni)];
  for (const x of d) L.push('- ' + x);
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdCuit(chat, args) {
  const v = String(args[0] || "").replace(/\D/g, "");
  if (v.length < 6) { await enviar(chat, "Uso: /cuit dni o cuit"); return; }
  const fmt = (c) => c.slice(0, 2) + "-" + c.slice(2, 10) + "-" + c.slice(-1);
  /* CUIL completo: se valida contra ARGOS por el DNI que lleva adentro. */
  if (v.length >= 11) {
    const c = v.slice(-11);
    const d = c.slice(2, 10);
    let j = await pedir("/argos/" + d);
    if (!j || !j.cuit) { await new Promise((ok) => setTimeout(ok, 1500)); j = await pedir("/argos/" + d); }
    const L = [];
    if (j && j.cuit) {
      L.push("CUIL " + fmt(c) + (String(j.cuit) === c ? " VALIDO" : " NO COINCIDE" + " (registro: " + fmt(String(j.cuit)) + ")"));
      if (j.nombreCompleto) L.push(j.nombreCompleto);
    } else L.push("CUIL " + fmt(c) + "- sin datos para DNI " + d);
    await enviarPre(chat, L.join(String.fromCharCode(10)));
    return;
  }
  const j = await pedir("/argos/" + v);
  if (!j || !j.cuit) { await enviar(chat, "Sin CUIL para ese DNI."); return; }
  await enviarPre(chat, "CUIL " + fmt(String(j.cuit)) + String.fromCharCode(10) + (j.nombreCompleto || ""));
}

/* Random real: DNI al azar del padron y ficha completa por ARGOS. */
/* Random real: DNI al azar del padron y datos por ARGOS. */
async function cmdRandomArgos(chat, args) {
  const n = Math.min(Math.max(Number(args[0]) || 1, 1), 5);
  await enviar(chat, "Buscando " + n + " persona(s) al azar...");
  for (let k = 0; k < n; k++) {
    const t = await pedirTexto("/random");
    const m = String(t || "").match(/\d{7,8}/);
    if (!m) { await enviar(chat, "Sin DNI al azar."); continue; }
    const dni = m[0];
    let j = await pedir("/argos/" + dni);
    if (!j || !j.nombreCompleto) { await new Promise((ok) => setTimeout(ok, 1800)); j = await pedir("/argos/" + dni); }
    if (!j || (!j.nombreCompleto && !j.fuente)) { await enviar(chat, "DNI " + dni + ": sin datos"); continue; }
    const L = [];
    if (j.nombreCompleto) L.push(j.nombreCompleto);
    L.push("DNI " + (j.dni || dni));
    if (j.cuit) {const c = String(j.cuit); L.push("CUIL " + c.slice(0, 2) + "-" + c.slice(2, 10) + "-" + c.slice(-1));}
    if (j.sexo) L.push("SEXO " + j.sexo + (j.sexoFuente ? " (" + j.sexoFuente + ")" : ""));
    if (j.fechaNac) L.push("NAC " + j.fechaNac);
    if (j.direccion) L.push("DIRECCION " + j.direccion);
    if (j.ciudad) L.push("CIUDAD " + j.ciudad);
    if (j.provincia) L.push("PROVINCIA " + j.provincia);
    if (j.cpostal) L.push("CP " + j.cpostal);
    if (j.fallecido) L.push("FALLECIDO");
    await enviarPre(chat, L.join(String.fromCharCode(10)));
  }
}

async function cmdFallecido(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /fallecido 30756789'); return; }
  const j = await pedir('/argos/' + dni);
  if (!j || !j.fuente || j.fuente === 'AUSENTE') { await enviar(chat, 'Sin datos para ese DNI.'); return; }
  await enviar(chat, (j.fallecido ? 'FALLECIDO' : 'VIVO') + (j.infoFallecimiento ? ' - ' + esc(j.infoFallecimiento) : '') + '\n' + esc(j.nombreCompleto || dni));
}

async function cmdArgos(chat) {
  const h = await pedir('/argos/health');
  const st = await pedir('/argos/stats');
  const L = ['ESTADO: ' + (h && h.ok ? 'OK' : 'FALLA')];
  if (h && h.motivo) L.push('motivo: ' + h.motivo);
  if (h && h.json) L.push('remoto: ' + JSON.stringify(h.json).slice(0, 160));
  if (st) L.push('cache: ' + (st.cacheados || 0) + ' fallos: ' + (st.fallos || 0));
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdPrewarm(chat, args) {
  const dnis = (args || []).join(',').replace(/\D/g, '');
  if (!dnis) { await enviar(chat, 'Uso: /prewarm 30756789,30123456'); return; }
  await enviar(chat, 'Precalentando...');
  const j = await pedir('/argos/prewarm', { dnis });
  const L = ['Precalentado ' + (j.pedidos || 0)];
  for (const r of (j.res || [])) L.push(r.dni + ' - ' + (r.fuente || '-'));
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}
async function cmdRandom(chat, args) {
  const n = Math.min(Math.max(Number(args[0]) || 1, 1), 5);
  await enviar(chat, 'Buscando ' + n + ' persona(s) al azar...');
  const t = await pedirTexto('/ficha-random?n=' + n);
  await enviarPre(chat, t);
}

async function cmdInfo(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /info 30756789'); return; }
  await enviar(chat, 'Consultando DNI ' + dni + '...');
  const t = await pedirTexto('/ficha-argos/' + dni + '?forzar=1');
  await enviarPre(chat, t);
}

/* Identidad ARGOS + scoring BCRA (con el CUIL real) + impositivo del padron si esta. */
async function cmdScoring(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7 || (dni.length > 8 && dni.length !== 11)) { await enviar(chat, 'Uso: /scoring 30756789 (DNI) o /scoring 20307567893 (CUIL)'); return; }
  /* Aviso de progreso ANTES de arrancar cuando el informe no esta cacheado:
   * el scoring ahora espera el NOSIS completo (hasta 4 min la primera vez) y
   * el silencio en ese lapso parece cuelgo. Con cache no molesta. */
  try {
    const pin = await pedir('/informe-pdf/' + dni);
    if (pin && pin.estado === 'preparando') {
      await enviar(chat, '🔎 Generando informe NOSIS de ' + dni + ' (tarda 1-2 min la primera vez). En cuanto esté, te mando el scoring completo.');
    }
  } catch (_) { /* el aviso es best-effort: si falla, seguimos igual */ }
  const t = await pedirTexto('/scoring/' + dni + '?forzar=1');
  await enviarPre(chat, t);
}

/* Identidad completa + familia + scoring + fiscal. */
async function cmdCompleto(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7 || (dni.length > 8 && dni.length !== 11)) { await enviar(chat, 'Uso: /completo 30756789 (DNI) o /completo 20307567893 (CUIL)'); return; }
  /* Mismo aviso de progreso que /scoring: puede esperar NOSIS entero. */
  try {
    const pin = await pedir('/informe-pdf/' + dni);
    if (pin && pin.estado === 'preparando') {
      await enviar(chat, '🔎 Generando informe NOSIS de ' + dni + ' (tarda 1-2 min la primera vez). Ya arranco con el resto.');
    }
  } catch (_) { /* best-effort */ }
  const t = await pedirTexto('/completo/' + dni + '?forzar=1');
  await enviarPre(chat, t);
}

/* Buscar por APELLIDO Y/O NOMBRE cuando no se tiene el DNI.
 * Dos fuentes en cascada: el padron AFIP local (2ms, indice por apellido_norm)
 * y si no aparece, NOSIS (2-4s, acepta apellido). Se muestran los candidatos
 * con su CUIL para que el usuario elija y despues consulte el DNI que salga. */
async function cmdBuscar(chat, args) {
  const q = String(args.join(' ') || '').trim();
  if (q.length < 3) { await enviar(chat, 'Uso: /buscar <apellido nombre>\nEj: /buscar PAPA CLAUDIO'); return; }

  /* Todo el trabajo pesado lo hace el server (tiene la DB); el bot solo pinta. */
  let filas = [];
  let fuente = '';
  try {
    const j = await pedir('/buscar', { q });
    if (j && Array.isArray(j.filas)) { filas = j.filas; fuente = j.fuente || 'padron'; }
    if (j && j.error && !filas.length) await enviar(chat, 'Error: ' + esc(j.error));
  } catch (e) {
    await enviar(chat, 'Error buscando: ' + esc(e.message || e));
    return;
  }

  if (!filas.length) {
    await enviar(chat, 'Sin resultados para "' + esc(q) + '"\n\nProba con solo el apellido, o apellido y nombre.');
    return;
  }

  const L = ['<b>' + filas.length + ' resultado(s)</b> - fuente: ' + esc(fuente), ''];
  for (const f of filas.slice(0, 10)) {
    const c = String(f.cuit || '').replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3');
    L.push(c + '  ' + esc(f.nombre || ''));
  }
  L.push('');
  L.push('Consulta ese DNI con /scoring');
  await enviar(chat, L.join('\n'));
}

/* Ficha de un vehiculo por patente/dominio, contra DNRPA via ARGOS.
 * Devuelve titularidad registral, transferencias 2024-2025 y permisos de
 * conducir. El server arma el texto; el bot lo manda pelado en un <pre>. */
async function cmdVehiculo(chat, args) {
  const dom = String(args.join('') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (dom.length < 5) {
    await enviar(chat, 'Uso: /vehiculo <dominio>\nEj: /vehiculo AB123CD\n\nTambien sirve /patente AB123CD y /auto AB123CD');
    return;
  }
  const t = await pedirTexto('/vehiculo/' + dom);
  await enviarPre(chat, t);
}

/* El informe NOSIS crudo, en PDF. Si no esta cacheado (~45s la primera vez)
 * se encola y se avisa, en vez de dejar al usuario esperando a ciegas. */
async function cmdPdf(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /pdf 30756789'); return; }
  const r = await pedirTelegram(baseUrl() + '/informe-pdf/' + dni + '?token=' + encodeURIComponent(process.env.RESOLVER_TOKEN || ''));
  const ct = r.headers.get('content-type') || '';
  const buf = Buffer.from(await r.arrayBuffer());
  if (!ct.includes('pdf')) {
    let j = {};
    try { j = JSON.parse(buf.toString()); } catch (_) {}
    if (j.estado === 'preparando') {
      await enviar(chat, 'El informe se esta preparando (~45s). Proba de nuevo en un rato.');
      return;
    }
    throw new Error('informe-pdf ' + r.status + ' ' + buf.toString().slice(0, 120));
  }
  const nombre = decodeURIComponent(r.headers.get('x-nombre') || dni);
  const form = new FormData();
  form.append('chat_id', String(chat));
  form.append('caption', nombre + ' - DNI ' + dni);
  form.append('document', new Blob([buf], { type: 'application/pdf' }), 'informe ' + dni + '.pdf');
  const rr = await pedirTelegram('https://api.telegram.org/bot' + process.env.TELEGRAM_TOKEN + '/sendDocument', { method: 'POST', body: form });
  const jj = await rr.json().catch(() => null);
  if (!rr.ok || !jj || !jj.ok) throw new Error('sendDocument ' + (jj?.description || rr.status));
}

async function cmdFamilia(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /familia 30756789'); return; }
  const j = await pedir('/argos/' + dni, { forzar: '1' });
  const fam = (j && Array.isArray(j.familia)) ? j.familia : [];
  if (!fam.length) { await enviar(chat, 'Sin grupo familiar para ese DNI.'); return; }
  const L = ['GRUPO FAMILIAR - ' + (j.nombreCompleto || dni) + ' (parentesco deducido por IA)'];
  for (const f of fam) L.push('- ' + (f.nombre || '') + ' DNI ' + (f.dni || '-') + (f.edad ? ' (' + f.edad + ')' : '') + (f.parentesco ? ' [' + f.parentesco + ']' : ''));
  await enviarPre(chat, L.join(String.fromCharCode(10)));
}

async function cmdNosis(chat, args) {
  const dni = String(args[0] || '').replace(/\D/g, '');
  if (dni.length < 7) { await enviar(chat, 'Uso: /nosis 30756789'); return; }
  await enviar(chat, 'Generando informe Nosis de ' + dni + '. Tarda entre 30 y 120 segundos, te aviso.');
  try {
    const r = await fetch(baseUrl() + '/nosis-argos/' + dni + '?token=' + (process.env.RESOLVER_TOKEN || ''));
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      await enviar(chat, 'Nosis fallo: ' + esc((j && j.motivo) || r.status));
      return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    const form = new FormData();
    form.append('chat_id', String(chat));
    form.append('caption', 'Nosis ' + dni);
    form.append('document', new Blob([buf], { type: 'application/pdf' }), 'nosis_' + dni + '.pdf');
    await pedirTelegram('https://api.telegram.org/bot' + process.env.TELEGRAM_TOKEN + '/sendDocument', { method: 'POST', body: form });
  } catch (e) { await enviar(chat, 'Error en /nosis: ' + esc(e.message || e)); }
}

/* Igual que pedirFirme pero devolviendo texto: sin esto un fetch colgado
 * dejaba mudo al bot para siempre, porque el loop de updates es secuencial. */
async function pedirTextoFirme(ruta, intentos = 1) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try {
      return await conTimeout(async (signal) => {
        const q = new URLSearchParams({ token: process.env.RESOLVER_TOKEN || '' });
        const sep = ruta.includes('?') ? '&' : '?';
        const r = await fetch(baseUrl() + ruta + sep + q, { signal });
        if (!r.ok) throw new Error('server ' + r.status);
        return await r.text();
      /* Mismo tope que la carrera del dispatcher: el server puede tardar ~29s
       * (medido 2026-12-17) y el corte viejo de 25s devolvia AbortError aunque
       * el scoring terminara bien. */
      }, Number(process.env.BOT_TOPE_MS || 300000));
    } catch (e) { ultimo = e; if (i < intentos) await new Promise((r) => setTimeout(r, 1000)); }
  }
  throw ultimo || new Error('el server tardo demasiado, proba de nuevo');
}
export async function pedirTexto(ruta) { return pedirTextoFirme(ruta); }
/* === fin informes === */

async function cmdBinInfo(chat, args) {
  const bin = String(args[0] || '').replace(/\D/g, '');
  if (!bin) { await enviar(chat, 'Uso: /bininfo 516585'); return; }
  const j = await pedir('/bininfo/' + bin, { forzar: '1' });
  const lineas = ['BIN ' + bin, 'marca: ' + (j.marca || '-'), 'tipo: ' + (j.tipo || '-'), 'banco: ' + (j.banco || '-'), 'pais: ' + (j.pais || '-'), 'moneda: ' + (j.moneda || '-'), 'fuente: ' + (j.fuente || 'local')];
  await enviarPre(chat, lineas.join('\n'));
}

/* Limites de ARGOS: los cupos son del POOL DE 10 IPs SUMADAS, no por IP.
 * 15/min, 100/h, 500/dia. nosis 3/min y UNA a la vez. Prohibido el barrido de
 * DNIs correlativos en rafaga. Pasarse = pausa progresiva (5m a 6h).
 * El server (lib/argos.js) es el que manda; esto es un segundo cinturon.
 */
const ARGOS_CMDS = new Set(['random','info','ar','familia','domicilios','cuit','fallecido','argos','estado','prewarm','local','renaper','cache','limites','vehiculo']);
const marcaBot = new Map();
let nosisBotOcupado = false;

async function turnoBot(max) {
  for (;;) {
    const ahora = Date.now();
    const m = (marcaBot.get('ar') || []).filter((t) => ahora - t < 60000);
    marcaBot.set('ar', m);
    if (m.length < max) { m.push(ahora); return; }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

function usoMinuto() {
  const ahora = Date.now();
  return (marcaBot.get('ar') || []).filter((t) => ahora - t < 60000).length;
}

async function conNosis(fn) {
  if (nosisBotOcupado) throw new Error('Nosis ocupado: esperá que termine la consulta en curso.');
  nosisBotOcupado = true;
  try { return await fn(); } finally { nosisBotOcupado = false; }
}

export const COMANDOS = new Set(['cargar', 'stock', 'bins', 'resumen', 'bin', 'full', 'cc', 'movs', 'vender', 'entrega', 'dame', 'reentrega', 'devolver', 'baja', 'reservar', 'expirar', 'saldo', 'etiqueta', 'precio', 'precios', 'exportar', 'alertas', 'stats', 'backup', 'purgar', 'bininfo', 'saldeadas', 'pedir', 'revisar', 'random', 'info', 'scoring', 'completo', 'pdf', 'todo', 'fiscal', 'nosis', 'familia', 'ar', 'domicilios', 'cuit', 'randomargos', 'fallecido', 'argos', 'estado', 'prewarm', 'local', 'renaper', 'cache', 'limites', 'buscar', 'bus', 'vehiculo', 'patente', 'auto']);

/* === atajos === */
export const ALIAS = {
  v: 'vender', venta: 'venta', c: 'cotizar', s: 'stock', b: 'bin', d: 'devolver',
  x: 'baja', r: 'reservar', e: 'entrega', m: 'movs', p: 'precio', pl: 'precios',
  al: 'alertas', st: 'stats', et: 'etiqueta', sa: 'saldo', bi: 'bininfo',
  re: 'reentrega', ca: 'cargar', f: 'full', ex: 'exportar',
  rnd: 'random', inf: 'info', nos: 'nosis', fam: 'familia',
  fisc: 'completo', fiscal: 'completo', todo: 'completo', todocompleto: 'completo',
  score: 'scoring', bcra: 'scoring', situacion: 'scoring',
  dom: 'domicilios', fal: 'fallecido', ag: 'estado', argos: 'estado', pw: 'prewarm',
  loc: 'local', ren: 'renaper', ch: 'cache', lim: 'limites',
  sal: 'saldeadas', sd: 'saldeadas',
  patente: 'vehiculo', auto: 'vehiculo', pp: 'vehiculo',
  q: 'pedir', pd: 'pedir', rv: 'revisar', dead: 'revisar', queja: 'revisar',
  anular: 'devolver', cancelar: 'cancel',
};
COMANDOS.add('cotizar');
COMANDOS.add('venta');
COMANDOS.add('ventas');
COMANDOS.add('cancel');

function partesVenta(args) {
  const txt = (args || []).map((x) => String(x));
  const nums = txt.filter((x) => /^[0-9]+$/.test(x));
  const otros = txt.filter((x) => !/^[0-9]+$/.test(x));
  const largo = nums.find((x) => x.length >= 6) || "";
  const corto = nums.find((x) => x.length < 6) || "";
  let n = corto ? Number(corto) : 0;
  if (!n) n = largo ? 1 : 0;
  return { n, bin: largo, comprador: otros.length ? otros[otros.length - 1] : "" };
}

async function precioDe(bin) {
  if (!bin) return null;
  try {
    const pr = await pedir('/stock/precios');
    const raw = pr && pr.precios;
    if (!raw) return null;
    let arr = [];
    if (Array.isArray(raw)) arr = raw;
    else if (typeof raw === 'object') arr = Object.entries(raw).map(([k, v]) => (v && typeof v === 'object') ? Object.assign({ bin: k }, v) : { bin: k, valor: v });
    const hit = arr.find((p) => String(p.bin || p.BIN || '') === String(bin));
    if (!hit) return null;
    const valor = Number(hit.valor || hit.precio || hit.monto || 0) || 0;
    if (!valor) return null;
    return { valor, moneda: hit.moneda || '' };
  } catch (_) { return null; }
}
/* === fin atajos === */

/* Anti-duplicado y corte de tiempo por comando: un comando nunca deja el bot colgado ni responde dos veces. */
const ULTIMO = new Map();
/* Comandos corriendo AHORA. El tope de tiempo no cancela el trabajo: si un
 * comando se pasa del tope sigue vivo. Sin este guard, cada reintento del
 * usuario apilaba otro zombie mandando mensajes al mismo chat. */
const ENCURSO = new Set();
/* Tope del comando: DEBE quedar por encima del timeout interno de los fetch
 * (12s x2 intentos = 24s), si no el race vence primero y deja corriendo en
 * segundo plano un zombie que sigue mandando mensajes al chat. */
const TOPE_MS = Number(process.env.BOT_TOPE_MS || 300000);
export async function manejarStock(chatId, cmd, args = [], payload = '') {
  const _raw = String(cmd || '').toLowerCase();
  const c = ALIAS[_raw] || _raw;
  if (!COMANDOS.has(c)) return false;
  const quien = aliasDe(chatId);  const firma = chatId + '|' + c + '|' + args.join(' ') + '|' + String(payload).slice(0, 60);
  const ahora = Date.now();
  const antes = ULTIMO.get(firma);
  if (antes && ahora - antes < 3000) return true;
  ULTIMO.set(firma, ahora);
  if (ULTIMO.size > 400) ULTIMO.clear();
  /* Si ese mismo comando ya esta corriendo (p.ej. el anterior se paso del
   * tope y quedo vivo), no lo apilamos: evita la catarata de mensajes. */
  if (ENCURSO.has(firma)) return true;

  try {
    const correr = async () => {
    if (ARGOS_CMDS.has(c) && c !== 'nosis') await turnoBot(15);
    if (c === 'cargar') await cmdCargar(chatId, args, payload, quien);
    else if (c === 'stock' || c === 'bins' || c === 'resumen') await cmdStock(chatId);
    else if (c === 'bin') await cmdBin(chatId, args);
    else if (c === 'cotizar') await cmdCotizar(chatId, args);
    else if (c === 'full') await cmdFull(chatId);
    else if (c === 'saldeadas') await cmdSaldeadas(chatId, args);
    else if (c === 'pedir') await cmdPedir(chatId, args, quien);
    else if (c === 'revisar') await cmdRevisar(chatId, args, quien);
    else if (c === 'cc') await cmdCc(chatId, args);
    else if (c === 'movs') await cmdMovs(chatId, args);
    else if (c === 'vender') await cmdVenderConBoton(chatId, args, quien);
    else if (c === 'venta') await cmdEntrega(chatId, args, quien, true);
    else if (c === 'entrega') await cmdEntrega(chatId, args, quien, false);
    else if (c === 'dame') await cmdDame(chatId, args, quien);
    else if (c === 'reentrega') await cmdReentrega(chatId, args);
    else if (c === 'devolver') await cmdDevolver(chatId, args, quien);
    else if (c === 'baja') await cmdBaja(chatId, args, quien);
    else if (c === 'reservar') await cmdReservar(chatId, args, quien);
    else if (c === 'expirar') await cmdExpirar(chatId);
    else if (c === 'saldo') await cmdSaldo(chatId, args, quien);
    else if (c === 'etiqueta') await cmdEtiqueta(chatId, args, quien);
    else if (c === 'precio') await cmdPrecio(chatId, args);
    else if (c === 'precios') await cmdPrecios(chatId);
    else if (c === 'exportar') await cmdExportar(chatId, args);
    else if (c === 'alertas') await cmdAlertas(chatId);
    else if (c === 'stats') await cmdStats(chatId);
    else if (c === 'ventas') await cmdVentas(chatId, args);
    else if (c === 'cancel') await cmdCancel(chatId);
    else if (c === 'backup') await cmdBackup(chatId);
    else if (c === 'purgar') await cmdPurgar(chatId, args);
    else if (c === 'bininfo') await cmdBinInfo(chatId, args);
    else if (c === 'random') await cmdRandom(chatId, args);
    else if (c === 'info') await cmdInfo(chatId, args);
    else if (c === 'scoring') await cmdScoring(chatId, args);
    else if (c === 'completo') await cmdCompleto(chatId, args);
    else if (c === 'buscar' || c === 'bus') await cmdBuscar(chatId, args);
    else if (c === 'vehiculo') await cmdVehiculo(chatId, args);
    else if (c === 'pdf') await cmdPdf(chatId, args);
    else if (c === 'nosis') await conNosis(() => cmdNosis(chatId, args));
    else if (c === 'familia') await cmdFamilia(chatId, args);
    else if (c === 'ar') await cmdAr(chatId, args);
    else if (c === 'domicilios') await cmdDomicilios(chatId, args);
    else if (c === 'cuit') await cmdCuit(chatId, args);
    else if (c === 'randomargos') await cmdRandomArgos(chatId, args);
    else if (c === 'fallecido') await cmdFallecido(chatId, args);
    else if (c === 'estado') await cmdArgos(chatId);
    else if (c === 'prewarm') await cmdPrewarm(chatId, args);
    else if (c === 'local') await cmdLocal(chatId, args);
    else if (c === 'renaper') await cmdRenaper(chatId, args);
    else if (c === 'cache') await cmdCache(chatId, args);
    else if (c === 'limites') await cmdLimites(chatId);
    };
    /* El timer se limpia al terminar: si no, queda vivo y dispara al pedo.
     * Y si correr() pierde el race, sigue vivo en segundo plano mandando
     * mensajes; el set ENCURSO evita que el mismo comando se re-dispare. */
    let timer;
    const tope = new Promise((_, mal) => { timer = setTimeout(() => mal(new Error('tardó demasiado, reintentá')), TOPE_MS); });
    ENCURSO.add(firma);
    try { await Promise.race([correr(), tope]); }
    finally { clearTimeout(timer); ENCURSO.delete(firma); }
  } catch (e) {
    log('ERROR chat=' + chatId + ' cmd=' + c + ': ' + (e?.message || e));
    await enviar(chatId, 'Error en /' + c + ': ' + esc(e?.message || e)).catch(() => {});
  }
  return true;
}

async function pedirTelegram(url, opciones, intentos = 3) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try {
      const r = await fetch(url, opciones);
      if (r.status >= 500 && i < intentos) { await new Promise((res) => setTimeout(res, 2000)); continue; }
      return r;
    } catch (e) {
      ultimo = e;
      if (i < intentos) await new Promise((res) => setTimeout(res, 2000));
    }
  }
  throw ultimo || new Error('telegram sin respuesta');
}

async function apiFirme(metodo, params, intentos = 1) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try { return await api(metodo, params); }
    catch (e) {
      ultimo = e;
      if (i < intentos) await new Promise((res) => setTimeout(res, 2000));
    }
  }
  throw ultimo;
}

api = apiFirme;

const conTimeout = async (fn, ms) => {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fn(ctrl.signal); } finally { clearTimeout(t); }
};

async function pedirFirme(ruta, params = {}, cuerpo = null, intentos = 2) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try {
      return await conTimeout(async (signal) => {
        const q = new URLSearchParams({ token: process.env.RESOLVER_TOKEN || '', ...params });
        const opciones = { method: cuerpo ? 'POST' : 'GET', signal };
        if (cuerpo) { opciones.headers = { 'content-type': 'application/json' }; opciones.body = JSON.stringify(cuerpo); }
        const r = await fetch(baseUrl() + ruta + '?' + q, opciones);
        const texto = await r.text();
        try { return JSON.parse(texto); } catch (_) { return { error: texto.slice(0, 300) }; }
      /* Igual que pedirTextoFirme: /ar y /local pasan por ARGOS y pueden tardar
       * 20-90s (medido 12.3s y 10.9s); el corte viejo de 12s abortaba comandos
       * que el server si iba a responder. Mismo tope que el resto del bot. */
      }, Number(process.env.BOT_TOPE_MS || 300000));
    } catch (e) {
      ultimo = e;
      /* Un server que se esta reiniciando (fetch failed / ECONNREFUSED) o un
       * timeout transitorio se reintenta una vez; un HTTP 4xx no. */
      const msg = String((e && (e.message || e.name)) || e);
      const transitorio = /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|abort|timeout|socket/i.test(msg);
      if (i < intentos && transitorio) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      throw e;
    }
  }
  throw ultimo;
}
pedir = pedirFirme;

async function apiFirme2(metodo, params, intentos = 2) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try {
      return await conTimeout(async (signal) => {
        const r = await fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_TOKEN + '/' + metodo, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || !j.ok) throw new Error('telegram ' + metodo + ' ' + (j?.description || r.status));
        return j.result;
      }, 10000);
    } catch (e) { ultimo = e; if (i < intentos) await new Promise((r) => setTimeout(r, 1500)); }
  }
  throw ultimo;
}
api = apiFirme2;

async function pedirTelegram2(url, opciones, intentos = 3) {
  let ultimo = null;
  for (let i = 1; i <= intentos; i++) {
    try { return await conTimeout((signal) => fetch(url, { ...opciones, signal }), 25000); }
    catch (e) { ultimo = e; if (i < intentos) await new Promise((r) => setTimeout(r, 2000)); }
  }
  throw ultimo;
}
pedirTelegram = pedirTelegram2;

let outboxOn=false;
let outboxCorriendo=false;
const outboxIntentos=new Map();
async function revisarOutbox(){
  /* Sin este guard el interval de 3s apilaba revisiones: si el server tarda
   * mas que el intervalo, se acumulaban y cada una reintentaba por su lado. */
  if(outboxCorriendo)return;
  outboxCorriendo=true;
  try{ await revisarOutboxUna(); } finally { outboxCorriendo=false; }
}
async function revisarOutboxUna(){
  let j;
  try{ j=await pedir('/outbox/pendientes',{n:5}); }catch(_){ return; }
  const lista=(j&&j.pendientes)||[];
  for(const p of lista){
    const chat=p.chat_id||process.env.TELEGRAM_ALLOW;
    try{
      if(p.tipo==='archivo') await enviarDoc(chat,p.nombre||'archivo.txt',p.contenido||'');
      else await enviarPre(chat,p.contenido||'');
      await pedir('/outbox/marcar',{},{id:p.id});
      outboxIntentos.delete(p.id);
      log('outbox enviado id='+p.id+' tipo='+p.tipo);
    }catch(e){
      const n=(outboxIntentos.get(p.id)||0)+1;
      outboxIntentos.set(p.id,n);
      log('outbox fallo id='+p.id+' intento='+n+': '+(e&&e.message?e.message:e));
      if(n>=5){ try{ await pedir('/outbox/marcar',{},{id:p.id,error:String(e&&e.message?e.message:e)}); }catch(_){} outboxIntentos.delete(p.id); }
    }
  }
}
export function iniciarOutbox(ms){
  if(outboxOn)return;
  outboxOn=true;
  setInterval(()=>{ revisarOutbox().catch(()=>{}); }, ms||10000);
  log('outbox poller activo');
}
if(process.env.BOT_NO_OUTBOX!=='1') setTimeout(()=>iniciarOutbox(10000),5000);

/* === botones de venta === */
const pendientes = new Map();
let seqOp = 0;

async function cmdCotizar(chatId, args) {
  const { n, bin } = partesVenta(args);
  const p = await precioDe(bin);
  const L = ['<b>Cotizacion</b>', 'bin: ' + (bin || '-'), 'cantidad: ' + (n || '-')];
  if (p) {
    L.push('precio: ' + p.valor + ' ' + p.moneda + ' c/u');
    if (n) L.push('<b>total: ' + (p.valor * n).toFixed(2) + ' ' + p.moneda + '</b>');
  } else L.push('sin precio cargado para ese BIN');
  await enviar(chatId, L.join('\n'));
}

async function cmdVenderConBoton(chatId, args, quien) {
  const { n, bin, comprador } = partesVenta(args);
  /* /vender 1234 — 4+ dígitos sueltos: no es una posición, es la tarjeta que
   * termina en 1234. La entrega ya, sin botón (como en el bot de referencia). */
  if (!bin && !comprador && n >= 1000) return cmdPedir(chatId, [String(n)], quien);
  const p = await precioDe(bin);
  const L = ['<b>Confirmar venta</b>'];
  if (n) L.push('cantidad: ' + n);
  L.push('bin: ' + (bin || '-'));
  if (comprador) L.push('comprador: ' + comprador);
  if (p) {
    L.push('precio: ' + p.valor + ' ' + p.moneda + ' c/u');
    if (n) L.push('<b>total: ' + (p.valor * n).toFixed(2) + ' ' + p.moneda + '</b>');
  } else L.push('sin precio cargado');
  const id = 'o' + (++seqOp) + '-' + Date.now();
  const norm = [];
  if (n) norm.push(String(n));
  if (bin) norm.push(bin);
  if (comprador) norm.push(comprador);
  pendientes.set(id, { tipo: 'vender', args: norm, ts: Date.now(), chat: chatId });
  await enviar(chatId, L.join('\n'), { reply_markup: { inline_keyboard: [[{ text: 'Confirmar', callback_data: 'op|ok|' + id }, { text: 'Cancelar', callback_data: 'op|no|' + id }]] } });
}

export async function resolverOperacion(chatId, accion, id) {
  const p = pendientes.get(id);
  if (!p) return { texto: 'Esa operacion ya se resolvio o expiro.' };
  pendientes.delete(id);
  if (Date.now() - p.ts > 30 * 60 * 1000) return { texto: 'Expiro (mas de 30 min). Repetila.' };
  if (accion === 'no') return { texto: 'Cancelada. No se toco el stock.' };
  if (p.tipo === 'vender') {
    await cmdEntrega(chatId, p.args, aliasDe(chatId), true);
    return { texto: 'Vendida. El .txt va en el mensaje de abajo.' };
  }
  return { texto: 'Listo.' };
}
/* === fin botones de venta === */
