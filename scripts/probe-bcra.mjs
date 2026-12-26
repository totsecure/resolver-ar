/* Prueba a mano del bloque "situacion crediticia" completo del BCRA.
 *
 * Uso: node scripts/probe-bcra.mjs 20424769542 27206574327 ...
 * (CUIT/CUIL, con o sin guiones). No toca produccion ni escribe nada.
 */
import { consultarSituacion } from '../lib/bcra-situacion.js';
import { consultarBcra } from '../lib/fuentes.js';

for (const arg of process.argv.slice(2)) {
  const cuit = String(arg).replace(/\D/g, '');
  const t0 = Date.now();
  const b = await consultarBcra(cuit);
  const sc = await consultarSituacion(cuit);
  console.log('==== ' + cuit + '  (' + (Date.now() - t0) + 'ms)  BCRA=' + b.estado +
    (b.denominacion ? '  ' + b.denominacion : '') + (b.periodo && b.periodo !== '-' ? '  per ' + b.periodo : ''));
  if (b.detalle) console.log('   ' + b.detalle);
  if (!sc.lineas.length) console.log('   (sin cheques, sin atraso, sin historial)');
  for (const l of sc.lineas) console.log(l.etiqueta ? l.etiqueta.padEnd(14) + l.valor : '   ' + l.valor);
  if (sc.faltantes.length) console.log('   faltantes: ' + sc.faltantes.join(', '));
}
