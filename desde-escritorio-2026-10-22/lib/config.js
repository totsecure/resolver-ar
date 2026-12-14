/* config.js — lectura de flags desde process.env o datos/server.env.
 * Los scripts no siempre cargan server.env; el server sí (scripts/server.sh).
 */
import fs from 'node:fs';
import path from 'node:path';

const RAIZ = path.join(import.meta.dirname, '..');
const RUTA_ENV = path.join(RAIZ, 'datos', 'server.env');
let cache = null;

function env() {
  if (cache) return cache;
  cache = {};
  try {
    const txt = fs.readFileSync(RUTA_ENV, 'utf8');
    for (const linea of txt.split('\n')) {
      const m = linea.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m) cache[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch (_) {}
  return cache;
}

export function config(k, def = null) {
  if (process.env[k] !== undefined && process.env[k] !== '') return process.env[k];
  const v = env()[k];
  return v === undefined ? def : v;
}

/** true = se permite inventar nacimiento/tramite. Default 1 (compatibilidad). */
export function sinteticoNacimiento() {
  return String(config('NACIMIENTO_SINTETICO', '1')).trim() !== '0';
}

export const PENDIENTE = '(pendiente)';
