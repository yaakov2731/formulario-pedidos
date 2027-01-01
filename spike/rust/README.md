# Spike Rust (aislado, no se usa en la app)

Material de medición de `docs/evaluacion-rust.md`. Nada de esto se publica ni toca la app.

- `src/main.rs`: port a Rust de la parte 1 de `consumoPorProducto` (`stock/js/sugerido.js`) para comparar tiempos con el JS original (`bench/js-bench.mjs`).
- `bench/stubs-supabase.sql`, `bench/setup-local.sh`, `bench/seed.sql`: Postgres local con el esquema real y datos **sintéticos**.
- `bench/f*.sql` + `bench/run.sh`: los cuatro flujos (crear pedido, stock y sugerido, pago a proveedor, cambio de estado y recepción) con pgbench.
- `bench/optimizacion-prueba.sql`: índices de la opción (b), probados solo en local.
- `bench/carrera_contar_local.sh` y `bench/carrera_conteo.sql`: reproducen la carrera de conteos simultáneos.

Nunca correr estos scripts contra la base de producción. Para borrar el spike alcanza con borrar esta carpeta.
