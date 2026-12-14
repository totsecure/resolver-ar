/* cartera.js — cruce con NUESTRAS carteras propias (datos locales, cero red).
 *
 * El titular pidio que el bot anote cuando un DNI consultado esta en cartera
 * nuestra. Fuentes (archivos reales del workspace, copiados a datos/):
 *   - datos/cartera-credicuotas.csv  (salida_mora.csv: cuil,dni,nombre,apellido,
 *     telefono,situacion,monto,dias_atraso,tramo,provincia) — Credicuotas mora.
 *   - datos/cartera-rentas.txt       (deudores-todos.txt: un DNI por linea) —
 *     multas Caminera / rentas Cordoba.
 * Politica: NUNCA se inventa nada. Si el archivo falta o una fila esta rota,
 * se salta; carteraDe() devuelve [] y los comandos siguen como siempre.
 * Sin dependencias: CSV de una linea de encabezados, parse a mano.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(import.meta.dirname, '..', 'datos');
const FUENTES = [
  { archivo: 'cartera-credicuotas.csv', origen: 'CREDICUOTAS', csv: true },
  { archivo: 'cartera-rentas.txt', origen: 'MULTAS CORDOBA', csv: false },
];

const MAPA = new Map();
let cargado = false;

function cargar() {
  if (cargado) return;
  cargado = true;
  for (const f of FUENTES) {
    let texto = '';
    try { texto = fs.readFileSync(path.join(DIR, f.archivo), 'utf8'); } catch (_) { continue; }
    const lineas = texto.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const linea of lineas) {
      if (f.csv) {
        if (/^cuil,/i.test(linea)) continue; // encabezado
        const c = linea.split(',');
        const dni = (c[1] || '').replace(/\D/g, '');
        if (dni.length < 7) continue;
        const ent = {
          origen: f.origen,
          nombre: [c[3], c[2]].filter(Boolean).join(' ') || null,
          situacion: c[5] || null,
          monto: Number(c[6]) || 0,
          dias: Number(c[7]) || 0,
          tramo: c[8] || null,
        };
        if (!MAPA.has(dni)) MAPA.set(dni, []);
        MAPA.get(dni).push(ent);
      } else {
        const dni = linea.replace(/\D/g, '');
        if (dni.length < 7) continue;
        if (!MAPA.has(dni)) MAPA.set(dni, []);
        MAPA.get(dni).push({ origen: f.origen, nombre: null, situacion: null, monto: 0, dias: 0, tramo: null });
      }
    }
  }
}

/** Entradas de cartera para un DNI, o [] si no esta en ninguna. */
export function carteraDe(dni) {
  cargar();
  const d = String(dni || '').replace(/\D/g, '');
  return MAPA.get(d) || [];
}

/** Lineas de texto para el bloque del scoring/completo (sin encabezado). */
export function lineasCartera(dni) {
  return carteraDe(dni).map((e) => {
    if (e.origen === 'CREDICUOTAS') {
      const monto = e.monto ? '$' + e.monto.toLocaleString('es-AR') : 'monto s/dato';
      return 'CREDICUOTAS  situacion ' + (e.situacion || '-') + ' · ' + monto + ' · ' + (e.dias || 0) + ' dias de mora' + (e.tramo ? ' (tramo ' + e.tramo + ')' : '');
    }
    return e.origen + '  en la lista de deudores';
  });
}
