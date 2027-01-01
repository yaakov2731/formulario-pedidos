// Mide el código PROPIO más pesado del flujo "calcular stock / pedido sugerido": consumoPorProducto (stock/js/sugerido.js),
// con los mismos movimientos que devuelve la consulta f2_movs28.sql. Uso: node spike/rust/bench/js-bench.mjs <movs.json> [repeticiones]
import { readFileSync } from 'node:fs';
import { consumoPorProducto } from '../../../stock/js/sugerido.js';
const movs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const n = Number(process.argv[3] || 200);
const d = new Date(); const hoy = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
for (let i = 0; i < 20; i++) consumoPorProducto({ movs, hoy }); // calentar el JIT
const t = [];
for (let i = 0; i < n; i++) { const t0 = process.hrtime.bigint(); const r = consumoPorProducto({ movs, hoy }); t.push(Number(process.hrtime.bigint() - t0) / 1e6); if (i === 0) globalThis.prods = r.size; }
t.sort((a, b) => a - b);
let tot = 0; for (const [, v] of consumoPorProducto({ movs, hoy })) tot += v.mov ? v.mov.total : 0;
console.log(JSON.stringify({ movimientos: movs.length, productos: globalThis.prods, total_consumido: tot, mediana_ms: +t[n >> 1].toFixed(3), p95_ms: +t[Math.floor(n * 0.95)].toFixed(3) }));
