/* Central de Deudores del BCRA — informe completo.
 *
 * Misma informacion que la consulta publica bcra.gob.ar/situacion-crediticia,
 * pero por la API oficial (sin captcha, sin clave). Esa pagina es un formulario
 * con Turnstile y no se puede postear sin navegador; atras usa estos mismos
 * endpoints:
 *   /CentralDeDeudores/v1.0/Deudas/{cuit}                     situacion del mes
 *   /CentralDeDeudores/v1.0/Deudas/ChequesRechazados/{cuit}   cheques
 *   /CentralDeDeudores/v1.0/Deudas/Historicas/{cuit}          24 meses
 *
 * `resumir` es puro (sin red) para poder testearlo con fixtures. `resumir`
 * devuelve [{etiqueta, valor}]; etiqueta '' es una linea de detalle.
 */
import { traer } from './fuentes.js';

const MAX_DETALLE_CHEQUES = 6;
const fmt = (n) => Number(n || 0).toLocaleString('es-AR');

const CAUSAL_LABEL = { 'SIN FONDOS': 'SIN FONDOS', 'DEFECTOS FORMALES': 'DEFECTOS FORMALES' };
const BANDERAS = [
  ['refinanciaciones', 'refinanciada'],
  ['recategorizacionOblig', 'recategorizacion obligatoria'],
  ['situacionJuridica', 'situacion juridica'],
  ['procesoJud', 'proceso judicial'],
  ['irrecDisposicionTecnica', 'irrecuperable por disposicion tecnica'],
  ['enRevision', 'en revision']
];

/* Codigo de entidad -> nombre. OJO: en cheques el numero es un "agrupamiento
 * por banco" (manual oficial) y NO coincide con el codigoEntidad de la tabla
 * /cheques/v1.0/entidades: los casos medidos usan 1-4 y esa tabla arranca en 5.
 * Por eso, si no hay coincidencia, se imprime el codigo crudo "ent N". */
export const nombreEntidad = (codigo, entidades) =>
  (entidades && entidades[String(codigo)]) || ('ent ' + codigo);

const fecha = (iso) => (iso ? String(iso).split('-').reverse().join('/') : '');

function chequesDe(results) {
  const items = [];
  for (const c of results.causales || []) {
    const causal = CAUSAL_LABEL[String(c.causal || '').toUpperCase()] || c.causal || 'causal ?';
    for (const e of c.entidades || []) {
      for (const d of e.detalle || []) items.push({ causal, entidad: e.entidad, ...d });
    }
  }
  return items.sort((a, b) => String(b.fechaRechazo || '').localeCompare(String(a.fechaRechazo || '')));
}

function lineasCheques(results, entidades) {
  const items = chequesDe(results);
  if (!items.length) return [];
  const total = items.reduce((a, i) => a + (Number(i.monto) || 0), 0);
  const impagas = items.filter(i => !i.fechaPagoMulta && String(i.estadoMulta || '').toUpperCase() === 'IMPAGA').length;
  const pagadasMulta = items.filter(i => i.fechaPagoMulta).length;
  const levantados = items.filter(i => i.fechaPago).length;
  let cabecera = items.length + ' rechazado' + (items.length === 1 ? '' : 's') + ' por $' + fmt(total);
  if (impagas) cabecera += ' - ' + impagas + ' con multa IMPAGA';
  if (pagadasMulta) cabecera += ' - ' + pagadasMulta + ' con multa paga';
  if (levantados) cabecera += ' - ' + levantados + ' pagado' + (levantados === 1 ? '' : 's');
  const L = [{ etiqueta: 'CHEQUES BCRA', valor: cabecera }];
  for (const i of items.slice(0, MAX_DETALLE_CHEQUES)) {
    let d = '\u00b7 ' + i.causal + ' ' + nombreEntidad(i.entidad, entidades) + ' $' + fmt(i.monto) + ' ' + fecha(i.fechaRechazo);
    if (i.fechaPago) d += ' pagado ' + fecha(i.fechaPago);
    if (!i.fechaPagoMulta && String(i.estadoMulta || '').toUpperCase() === 'IMPAGA') d += ' multa IMPAGA';
    else if (i.fechaPagoMulta) d += ' multa paga ' + fecha(i.fechaPagoMulta);
    else if (i.estadoMulta) d += ' multa ' + i.estadoMulta;
    if (i.nroCheque) d += ' ch ' + i.nroCheque;
    L.push({ etiqueta: '', valor: d });
  }
  if (items.length > MAX_DETALLE_CHEQUES) L.push({ etiqueta: '', valor: '\u00b7 ... ' + (items.length - MAX_DETALLE_CHEQUES) + ' mas' });
  return L;
}

function lineasEntidades(periodo) {
  const ents = (periodo && periodo.entidades) || [];
  const L = [];
  const conAtraso = ents.filter(e => Number(e.diasAtrasoPago) > 0)
    .sort((a, b) => Number(b.diasAtrasoPago) - Number(a.diasAtrasoPago));
  if (conAtraso.length) {
    const peor = conAtraso[0];
    L.push({ etiqueta: 'ATRASO', valor: Number(peor.diasAtrasoPago) + ' dias (' + peor.entidad + ')' });
  }
  const cuenta = new Map();
  for (const e of ents) for (const [campo, texto] of BANDERAS) if (e[campo]) cuenta.set(texto, (cuenta.get(texto) || 0) + 1);
  if (cuenta.size) {
    L.push({ etiqueta: 'OBSERVACIONES', valor: [...cuenta].map(([t, n]) => n + ' ' + t).join(' | ') });
  }
  return L;
}

function lineasHistorial(results) {
  const periodos = results.periodos || [];
  if (!periodos.length) return [];
  const peorDe = (p) => Math.max(0, ...(p.entidades || []).map(e => Number(e.situacion) || 0));
  const peor = Math.max(0, ...periodos.map(peorDe));
  if (!peor) return [];
  const enPeor = periodos.filter(p => peorDe(p) === peor);
  if (!enPeor.length) return [];
  /* periodos vienen del mas nuevo al mas viejo */
  const desde = enPeor[enPeor.length - 1].periodo;
  const hace = (p) => (p ? p.slice(0, 4) + '-' + p.slice(4) : '');
  let txt = enPeor.length + ' de ' + periodos.length + ' meses en situacion ' + peor;
  if (desde && desde !== periodos[0].periodo) txt += ' (desde ' + hace(desde) + ')';
  else if (enPeor.length === periodos.length) txt += ' (los ' + periodos.length + ' meses)';
  return [{ etiqueta: 'HISTORIAL', valor: txt }];
}

export function resumir(datos = {}, opciones = {}) {
  const L = [];
  const ch = datos.cheques && datos.cheques.results;
  if (ch) L.push(...lineasCheques(ch, opciones.entidades));
  const de = datos.deudas && datos.deudas.results;
  if (de) L.push(...lineasEntidades((de.periodos || [])[0]));
  const hi = datos.historicas && datos.historicas.results;
  if (hi) L.push(...lineasHistorial(hi));
  return L;
}

const BASE = 'https://api.bcra.gob.ar/CentralDeDeudores/v1.0/Deudas';
const historiasOk = (r) => !!(r && r.ok && r.json && r.json.results);
const pedir = (url) => traer(url, {
  headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
  cache: 'no-store'
});

/* Historial: 24 periodos, cambia una vez por mes. 24 h de cache en memoria
 * ahorra un GET pesado (10 KB) sin que el dato deje de ser el del mes. */
const TTL_HIST = 24 * 60 * 60 * 1000;
const hist = new Map();
function histCache(cuit) {
  const h = hist.get(cuit);
  if (h && Date.now() < h.hasta) return h.json;
  return undefined;
}
function guardarHist(cuit, json) {
  if (hist.size > 800) hist.delete(hist.keys().next().value);
  hist.set(cuit, { json, hasta: Date.now() + TTL_HIST });
}

/* Best-effort: el endpoint que falla no rompe el resto del bloque. */
export async function consultarSituacion(cuit, opciones = {}) {
  const c = String(cuit).replace(/\D/g, '');
  if (c.length !== 11) return { cuit: c, lineas: [], faltantes: ['cheques', 'atraso', 'historial'] };
  /* `deudas` ya lo trae quien llama (consultarBcra): no se repite el GET. */
  const cacheado = histCache(c);
  const [deudas, cheques, historicasP] = await Promise.all([
    opciones.crudo ? Promise.resolve({ ok: true, json: opciones.crudo }) : pedir(BASE + '/' + c),
    pedir(BASE + '/ChequesRechazados/' + c),
    cacheado !== undefined ? Promise.resolve({ ok: true, json: cacheado }) : pedir(BASE + '/Historicas/' + c)
  ]);
  const historicas = await historicasP;
  const json = (r) => (r.ok ? r.json : null);
  if (historiasOk(historicas)) guardarHist(c, historicas.json);
  const faltantes = [];
  if (!json(cheques)) faltantes.push('cheques');
  if (!json(historicas)) faltantes.push('historial');
  if (!json(deudas)) faltantes.push('entidades');
  const datos = { deudas: json(deudas), cheques: json(cheques), historicas: json(historicas) };
  const impagas = chequesDe((datos.cheques && datos.cheques.results) || {})
    .filter(i => !i.fechaPagoMulta && String(i.estadoMulta || '').toUpperCase() === 'IMPAGA').length;
  return { cuit: c, lineas: resumir(datos), chequesImpagos: impagas, faltantes };
}
