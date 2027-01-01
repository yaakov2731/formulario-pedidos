# ¿Conviene reescribir la app de pedidos en Rust?

Fecha: 1 de enero de 2027. Rama: `claude/project-thread-9q13fj`. Alcance: análisis y un prototipo aislado en `spike/rust/`. No se tocó código de la app.

## Resumen

**Recomendación: (b) optimizar lo actual. No reescribir en Rust, ni completo ni por partes.** Confianza: media (ver "Lo que no pude comprobar").

El dato que más pesa: en el flujo más caro que medí (calcular stock y pedido sugerido de un local), la base de datos tarda entre 50 y 150 ms según la historia acumulada y el código propio 4 ms. Un índice bajó la parte de la base a 21 ms con 1 año de historia y a 13 ms la consulta de 4 semanas; el port a Rust del cálculo propio ahorró unos 3 ms en un servidor. Además, casi no hay un "servidor propio" para reescribir: la lógica vive en el navegador (JavaScript), en funciones SQL de Postgres (Supabase) y en Apps Script de Google, y ninguno de esos lugares ejecuta Rust salvo compilado a WebAssembly.

Lo que sí apareció y vale la pena arreglar no depende del lenguaje: dos conteos simultáneos del mismo producto duplican el ajuste de stock (20 de 20 intentos en la prueba), los cambios de estado de un pedido no tienen guardia en la base, y la consulta de stock se vuelve más lenta a medida que se acumula historia.

---

## 0. Qué hay en el repositorio

Revisado con `ls`, `cat .github/workflows/deploy.yml`, `cat stock/vendor/README.md` y `grep` sobre el código.

| Parte | Qué es | Lenguaje / plataforma | Estado |
|---|---|---|---|
| `stock/` | **App viva** de stock y compras (encargados y gerencia) | JavaScript (módulos ES) que corre en el navegador del celular, sin servidor propio | Donde se trabaja desde oct-2026 (104 PR mergeados entre el 16/10 y el 17/12/2026) |
| `supabase/migrations/` | Base de datos, permisos (RLS) y lógica de negocio en funciones SQL | Postgres (Supabase) | 36 migraciones |
| `supabase/functions/leer-factura/` | Lee facturas y comprobantes con IA | TypeScript en Deno (Supabase Edge Functions) | 1 función |
| `index.html` + `gas/` | App vieja de pedidos | HTML/JS + Google Apps Script sobre Google Sheets | Convive |
| `app/` + `v3/` | App "Docks" V3 | JS + Apps Script sobre Google Sheets | Convive |

- **Base de datos:** Postgres de Supabase (`stock/config.js`: `SUPABASE_URL: "https://zunyzlpzofbyqplgiupl.supabase.co"`), más dos planillas de Google para las apps viejas.
- **Integraciones** (`grep -rhoE "https?://[a-zA-Z0-9.-]+" stock/js supabase/functions supabase/migrations app/js v3/gas gas v3/*.js | sort | uniq -c`):
  - `wa.me` (9): WhatsApp por enlace, sin API ni credenciales.
  - `api.telegram.org` (6): aviso de pedidos desde la base con `net.http_post` (`supabase/migrations/0006_aviso_telegram.sql`).
  - Anthropic (Claude) desde la Edge Function: `import Anthropic from "npm:@anthropic-ai/sdk"` (`supabase/functions/leer-factura/index.ts:13`).
  - Núcleo IT (facturación): no hay API, se sube el Excel y lo lee SheetJS en el navegador.
- **Pagos:** la app **no cobra a clientes**. No hay pasarela (Stripe, Mercado Pago, etc.): `grep -rniE "stripe|mercadopago|paypal"` solo encuentra comentarios sobre leer la foto de un comprobante de Mercado Pago. "Pagos" en la app significa registrar transferencias hechas **a proveedores** (`registrar_pago`). Tampoco hay envíos (ni Andreani ni OCA).
- **Tests:** scripts `verify-*.js` (Node, sin framework) y `e2e-*.js` (Playwright contra un Supabase simulado). La CI corre 20 `verify-*` (`.github/workflows/deploy.yml`, job `verify`). Las pruebas SQL (`verify-supabase.js` y otras) usan pglite y **no están en la CI**.
- **Despliegue:** al mergear a `main`, GitHub Actions publica el front en GitHub Pages y los dos Apps Script con `clasp`. Las migraciones SQL se pegan a mano en Supabase.

**Consecuencia para la pregunta:** "reescribir en Rust" no reemplaza un backend, porque no hay un backend propio. Significaría compilar el front a WebAssembly (Leptos, Dioxus) o crear un servidor Rust nuevo entre el celular y la base, que hoy no existe y que habría que operar, asegurar y pagar.

## 1. Inventario

### Tamaño del código por módulo

Comando:

```bash
for d in "stock/js:*.js" "stock/css:*.css" "supabase/migrations:*.sql" "supabase/functions:*.ts" \
         "app/js:*.js" "v3/gas:*.gs" "v3:*.js" "gas:*.gs" "scripts:*.js"; do
  dir=${d%%:*}; pat=${d##*:}
  if [ "$dir" = v3 ]; then files=$(find v3 -maxdepth 1 -name "$pat"); else files=$(find $dir -name "$pat" -not -path '*/vendor/*'); fi
  echo "$dir ($pat): $(echo "$files" | grep -c .) archivos, $(cat $files | wc -l) líneas"
done; wc -l index.html admin.js
```

Salida:

```
stock/js (*.js): 77 archivos, 13457 líneas
stock/css (*.css): 1 archivos, 2828 líneas
supabase/migrations (*.sql): 36 archivos, 3358 líneas
supabase/functions (*.ts): 1 archivos, 177 líneas
app/js (*.js): 23 archivos, 3351 líneas
v3/gas (*.gs): 11 archivos, 2589 líneas
v3 (*.js): 4 archivos, 4486 líneas
gas (*.gs): 11 archivos, 4232 líneas
scripts (*.js): 71 archivos, 17140 líneas
  5132 index.html
```

Lo que importa para la app viva: unas **19.800 líneas** (JS 13.457 + CSS 2.828 + SQL 3.358 + TS 177). Las líneas incluyen comentarios y líneas vacías.

### Dependencias externas

No hay `package.json` ni bundler: las librerías están copiadas en `stock/vendor/` (`cat stock/vendor/README.md`):

| Dependencia | Versión en el repo | Para qué |
|---|---|---|
| `@supabase/supabase-js` | 2.118.0 | Cliente de base, login y archivos |
| SheetJS `xlsx` | 0.18.5 | Leer el Excel de Núcleo IT |
| PDF.js `pdfjs-dist` | 4.10.38 | Leer texto de comprobantes PDF |
| `npm:@anthropic-ai/sdk` (Edge Function) | sin fijar versión | Lectura de facturas con Claude |
| `npm:@supabase/supabase-js@2` (Edge Function) | 2.x | Verificar permisos en la función |
| `@google/clasp` (solo CI) | la última | Publicar Apps Script |
| Playwright, pglite (solo pruebas locales) | sin fijar | e2e y pruebas SQL |

### Cobertura de tests

No hay herramienta de cobertura configurada. La medí con la cobertura nativa de V8 sobre los `verify-*` que ejecutan módulos de `stock/js`:

```bash
for t in verify-stock verify-sugerido verify-reposicion verify-costos verify-perdida verify-hoja verify-conteo-tipo; do
  NODE_V8_COVERAGE=$S/cov node scripts/$t.js >/dev/null 2>&1; echo "$t exit=$?"; done
node $S/cov.js $S/cov $PWD     # script propio: cuenta líneas no vacías ejecutadas
```

Salida (extracto):

```
stock/js/sugerido.js               132 / 141
stock/js/pagos-util.js             140 / 155
stock/js/util.js                   138 / 288
módulos de stock/js ejecutados: 13 de 77
líneas ejecutadas: 1231 de 12640 = 9.7%
```

- **Front (`stock/js`): 9,7 % de las líneas, y solo 13 de 77 módulos.** Lo cubierto son las funciones puras (sugerido, costos, pagos, lector de comprobantes). Las pantallas (pedir, aprobar, recibir) solo se prueban con los e2e de Playwright, que no corren en la CI.
- **SQL:** las pruebas con pglite pasan todas, pero no están en la CI. Las corrí instalando pglite en una carpeta temporal (`npm install --prefix $S/pglite @electric-sql/pglite`):

```
verify-supabase exit=0 OK=247 FAIL=0
verify-hoja exit=0 OK=26 FAIL=0
verify-conteo-tipo exit=0 OK=9 FAIL=0
verify-mensajes exit=0 OK=22 FAIL=0
verify-recibir-encargado exit=0 OK=24 FAIL=0
```

Hay 328 chequeos SQL que pasan, pero "línea por línea" de SQL no tiene una medida equivalente y no la inventé.

## 2. Dónde está el problema de verdad

### Cómo medí

- **Base:** Postgres 16.16 local (binarios ya instalados en el contenedor, sin instalar nada a nivel sistema), con **el esquema real**: las 36 migraciones de `supabase/migrations/` aplicadas sobre lo mínimo de Supabase simulado (`spike/rust/bench/stubs-supabase.sql`).
- **Datos sintéticos** (`spike/rust/bench/seed.sql`): 5 locales, 1.200 productos por local, 8 proveedores, 300 movimientos por local y día, 1 pedido de 15 productos por local, proveedor y semana. Dos escalas: **1 año** (553.500 movimientos) y **3 años** (1.648.500). No son datos reales: el volumen real no lo pude consultar (ver punto 7 y "Lo que no pude comprobar").
- **Cada flujo se corre como lo hace la app:** rol `authenticated` con las políticas RLS activas y el usuario de gerencia, igual que PostgREST. Herramienta: `pgbench -n -c 1` (`spike/rust/bench/run.sh`).
- **Máquina:** contenedor con 4 vCPU Intel Xeon 2,1 GHz y 15 GB de RAM. Node 22.24, rustc 1.100.1.
- **Lo que esto NO mide:** la red entre el celular y Supabase, ni el CPU de un celular. Por eso, aparte, cuento cuántos viajes a la base hace cada flujo, leyendo el código.

### Los cuatro flujos

La app no "cobra": el flujo de plata es **registrar un pago a un proveedor**. Los cuatro flujos medidos son:

| Flujo | Qué hace la app (código) | Idas y vueltas a la base, en serie |
|---|---|---|
| F1 Crear pedido | `enviarGrupo` (`stock/js/pedir.js:357`): `crearOrdenSolo` + `agregarItems`, **un proveedor después del otro** (`pedir.js:407`, `for (const g of gruposDePedido())`) | 2 por proveedor (8 proveedores = 16) |
| F2 Calcular stock y sugerido | `cargarStock` (`stock/js/api.js:170`, vista `stock_actual`) + `datosSugerido` (`api.js:635`, movimientos de 28 días) + `consumoPorProducto` en JS | Páginas de 1.000 filas (`api.js:34`, `PAG = 1000, EN_PARALELO = 4`): stock 1.200 filas = 2 tandas; movimientos 8.100 filas = 3 tandas |
| F3 Pago a proveedor | `rpc('registrar_pago')` (`supabase/migrations/0004_pagos_tablero.sql`) | 1 (más la subida del comprobante) |
| F4 Cambiar estado / recibir | `actualizarOrden(id, {estado})` (`api.js:292`); `rpc('recibir_orden')` (`0020_recibir_corregir.sql:18`) | 1 |

### Tiempo dentro de la base (1 año de historia)

Comando: `PGHOST=... PGPORT=55432 PGUSER=postgres spike/rust/bench/run.sh pedidos`

Salida, sin los índices de la opción (b) (primera corrida) y la tanda de 8 clientes:

```
f1_crear_pedido      3.108 ms
f4_estado            1.254 ms
f4_recibir           5.667 ms
f3_pago              0.789 ms
f2_stock             63.776 ms
f2_movs28            32.948 ms
-- 8 clientes a la vez (carga concurrente):
f1_crear_pedido      5.758 ms
f2_stock             154.686 ms
```

Con la tabla ya con `vacuum analyze`, tres corridas seguidas de F2 (`pgbench -n -c1 -t 200 -f f2_stock.sql` y `f2_movs28.sql`):

```
SIN índices nuevos (tabla ya con vacuum):
latency average = 53.904 ms     (stock)
latency average = 34.837 ms     (movimientos 28 días)
latency average = 55.656 ms
latency average = 32.700 ms
latency average = 52.307 ms
latency average = 33.675 ms
```

**Por qué F2 es caro:** `EXPLAIN ANALYZE` de la consulta de stock de un local:

```
->  Sort  (actual time=71.149..84.817 rows=118200 loops=1)
      ->  Bitmap Heap Scan on movimientos  (actual time=5.619..38.630 rows=118200 loops=1)
Execution Time: 104.528 ms
```

La vista `stock_actual` (`supabase/migrations/0001_base.sql:140`) suma **toda** la historia de movimientos del local (118.200 filas) para devolver 1.200 saldos. La de 28 días recorre las mismas 118.200 filas porque no hay índice por fecha (índices existentes: `movimientos_pkey`, `mov_local_prod_idx (local_id, producto_id)` y `movimientos_producto_idx`) y devuelve 8.100.

**Con 3 años de historia** (`./run.sh pedidos3 soloF2`), crece en proporción a la historia:

```
movimientos en la base: 1648500
f2_stock           155.069 ms
f2_movs28          80.632 ms
```

### Tiempo del código propio

El cálculo propio más pesado de estos flujos es `consumoPorProducto` (`stock/js/sugerido.js:23`). Lo medí con los mismos 8.100 movimientos que devuelve F2 (`spike/rust/bench/js-bench.mjs`):

```
TZ=UTC node spike/rust/bench/js-bench.mjs movs28.json 500
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":4.116,"p95_ms":6.579}
```

F1, F3 y F4 casi no tienen cálculo propio: arman un JSON y llaman a la base.

### Reparto del tiempo en F2 (1 año, sin índices)

| Parte | Tiempo | Fuente |
|---|---|---|
| Base: stock | ~54 ms | pgbench, arriba |
| Base: movimientos 28 días | ~34 ms | pgbench, arriba |
| Código propio (JS) | ~4 ms (servidor; en un celular será más, no lo medí) | js-bench |
| Red celular ↔ Supabase | **no medido**: 5 tandas de viajes en serie solo para F2 | conteo en el código |

**Conclusión con números:** en F2, el código propio es 4 de ~92 ms medidos (**4 %**), y eso sin contar la red. En F1, F3 y F4, la base tarda de 1 a 6 ms y el resto es red y viajes en serie. **Reescribir el código propio en Rust ataca el 4 %; el 96 % medido está en la base y la parte que no medí es red.**

### Prueba de la opción (b): índices

`spike/rust/bench/optimizacion-prueba.sql` (solo se probó en la base local; **no es una migración**):

```sql
create index if not exists mov_local_fecha_idx on public.movimientos(local_id, creado_en);
create index if not exists mov_local_prod_cant_idx on public.movimientos(local_id, producto_id) include (cantidad);
```

Resultado, misma base ya con vacuum y tres corridas:

| | Stock (1 año) | Movimientos 28 días (1 año) | Stock (3 años) | Movimientos 28 días (3 años) |
|---|---|---|---|---|
| Sin índices | 52–56 ms | 33–35 ms | 149–155 ms | 78–81 ms |
| Con índices | 21–22 ms | 12,5–13 ms | 63–66 ms | 13–15 ms |

```
CON índices:
latency average = 21.748 ms
latency average = 12.500 ms
...
movimientos en la base: 1648500
f2_stock           65.930 ms
f2_movs28          14.866 ms
```

Con el índice, la consulta de 28 días deja de depender de la historia. El stock sigue creciendo con la historia (63 ms a 3 años): la solución de fondo es guardar el saldo por producto (una tabla de saldos o un corte mensual) en vez de sumar todo cada vez. Eso es SQL, no cambio de lenguaje.

### Prototipo en Rust (`spike/rust/`)

Porté a Rust la parte 1 de `consumoPorProducto` (salidas de 4 semanas por producto), con la misma entrada y la misma regla. Da el mismo resultado (`total_consumido: 20287` en ambos).

```
cd spike/rust && cargo build --release
TZ=UTC ./target/release/consumo-spike movs28.json 500     # Rust
TZ=UTC node bench/js-bench.mjs movs28.json 500            # JS original
```

Salida (3 rondas alternadas):

```
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":0.917,"p95_ms":1.475}   Rust
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":4.558,"p95_ms":7.954}   JS
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":0.934,"p95_ms":1.601}   Rust
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":4.057,"p95_ms":6.716}   JS
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":0.730,"p95_ms":1.174}   Rust
{"movimientos":8100,"productos":1200,"total_consumido":20287,"mediana_ms":6.554,"p95_ms":7.913}   JS
```

Rust es ~5 veces más rápido en el cálculo, pero **ahorra unos 3–5 ms en un flujo donde solo la base tarda ~90 ms** (o ~35 ms con los índices). Para usarlo en la app habría que compilarlo a WebAssembly y pasarle los 8.100 movimientos desde JS; ese costo de cruce no lo medí y se comería parte de la ganancia.

### Las cuatro razones, revisadas en el código

| Razón posible | ¿Aparece? | Evidencia |
|---|---|---|
| Lentitud en horas pico | **Sí, y fue en la base.** El único episodio documentado de lentitud (30/10/2026) fue por las políticas RLS: "/rest/v1/productos a 2 s por página". Se arregló con SQL (`supabase/migrations/0023_rls_rapido.sql`, "304 ms → 12 ms por página" según la nota de ese trabajo). Hoy la consulta de stock crece con la historia (medido arriba). | PR "App stock: más rápida con catálogos grandes…" (2 PR con ese título en `gh api repos/yaakov2731/formulario-pedidos/pulls`), memoria del proyecto `stock-velocidad` |
| Costo de servidores | **No aplica en el código.** No hay servidores propios: GitHub Pages, un Supabase y Apps Script. Una reescritura en Rust *agregaría* un servidor. No tengo el plan ni la factura de Supabase. | `deploy.yml`, `stock/config.js` |
| Errores en producción | **Sí hubo, pero de lógica, no de memoria ni de tipos.** 4 de 104 títulos de PR mencionan arreglos (`grep -ciE "arregl\|corrig\|fix\|error\|falla\|bug"` sobre los títulos), entre ellos "Fix afternoon timestamps…" (zona horaria). La carrera de conteos del punto 3 es un error de concurrencia en SQL. Rust no evita ninguno de los dos. | lista de PR |
| Dificultad para mantener | **Parcial.** Hay 19.800 líneas sin tipos, con 9,7 % de cobertura en el front y pruebas SQL fuera de la CI. Eso se arregla con pruebas y CI, no con otro lenguaje: cambiar a Rust haría que quien mantiene hoy (el dueño con Claude Code, sin experiencia en Rust que conste) dependa de un lenguaje más difícil. | punto 1 |

## 3. Riesgos del dominio que una reescritura pondría en juego

| Riesgo | Dónde está resuelto hoy | ¿Lo cubre un test? | Hallazgo |
|---|---|---|---|
| **Pagos duplicados** (el equivalente de "cobros duplicados") | Índice único `pagos_numero_operacion_uq` (`0001_base.sql:264`) y control en `registrar_pago` (`0004_pagos_tablero.sql:81`: "ya está cargada: no se registra dos veces") | **Sí**: `verify-supabase.js`: "la misma operación no se carga dos veces (mensaje claro, sin fila nueva)" | Un pago **sin número de operación** no tiene esa protección: dos envíos crean dos pagos |
| **Facturas duplicadas** | `unique (proveedor_id, numero)` (`0001_base.sql:243`) | **Sí**: "0018: la misma factura no se recibe dos veces" | — |
| **Pedido enviado dos veces** | El reintento reusa la orden ya creada (`pedir.js:353-362`, `enviado.ordenes`); los productos van en un solo insert; `unique (orden_id, producto_id)` (`0001_base.sql:179`) | Solo e2e con simulación (`e2e-pedidos-pasos.js`), fuera de la CI | Si llegó el insert pero se perdió la respuesta, el reintento choca con el `unique` y muestra un error aunque el pedido quedó bien (también anotado en `ESTADO.md`). Crear la orden y sus productos son dos llamadas, no una transacción |
| **Recepción doble** | `recibir_orden` bloquea la orden (`for update`) y exige estado `enviada` o `parcial` (`0020_recibir_corregir.sql:29-31`) | **Sí**: "recibir_orden con ítem inválido falla y revierte todo", "gerencia recibe parcial (4 de 6)" | En `parcial` se puede volver a recibir (es a propósito); un doble envío en ese estado suma dos veces |
| **Concurrencia sobre el mismo stock** | El stock es un libro de movimientos que solo suma (`0001_base.sql:121-143`): pedidos y recepciones simultáneos no se pisan | Sin test de concurrencia | **Error confirmado:** `contar_local` (`0028_conteo_apertura_cierre.sql:36`) y `registrar_conteo` (`0001_base.sql:152`) leen el saldo y después insertan la diferencia, sin bloqueo. Dos envíos simultáneos del mismo conteo duplican el ajuste. Medido: `spike/rust/bench/carrera_contar_local.sh pedidos 20` → **"20 de 20 intentos terminaron con el stock mal"** (47 en vez de 40). Se arregla con un bloqueo por producto en SQL (`pg_advisory_xact_lock` o `select … for update`); en Rust el error sería el mismo, porque está en la base |
| **Transiciones de estado del pedido** | Solo una lista de estados válidos (`check (estado in (...))`, `0001_base.sql:168`); el front cambia el estado directo (`api.js:292`, `g-centro.js:173`), y RLS decide quién puede | Solo e2e con simulación | La base no impide saltos inválidos (por ejemplo, de `recibida` a `borrador`). Se arregla con un trigger que valide la transición |
| **Redondeos de dinero** | `numeric(14,2)` en la base; en JS `redondear = Math.round(n*100)/100` (`stock/js/pagos-util.js:6`); tolerancia de medio centavo en imputaciones (`0004_pagos_tablero.sql:100,106`); una factura que debe menos de $1 cuenta como pagada (`api.js:510`) | **Sí**, en parte: `pagos-util.js` ejecutado al 90 % (140/155 líneas) por los verify; lector de montos con centavos probado (`150000.5`) | Razonable. Los cálculos de plata en JS usan punto flotante con redondeo final; hoy no vi un caso que falle |
| **Zonas horarias** | La base usa `'America/Argentina/Buenos_Aires'` en 4 lugares de 3 migraciones (`0014`, `0026`, `0033`); el front usa la fecha del celular (`aISO`, `stock/js/util.js:235`) | Parcial (`verify-sugerido.js`) | Hay 14 usos de `current_date` en las migraciones (`grep -c current_date supabase/migrations/*.sql`) (por ejemplo `pagos.fecha default current_date`) que dependen de la zona horaria configurada en la base, y no pude ver cuál es en producción. Ya hubo un error de este tipo ("Fix afternoon timestamps in the original app") |

**Lectura:** los riesgos de plata están razonablemente resueltos **en la base**, con tests SQL. Justamente por eso una reescritura es peligrosa: esas reglas viven en 3.358 líneas de SQL y en tests que habría que volver a escribir y volver a probar. Los dos problemas abiertos (carrera de conteos y transiciones sin guardia) se arreglan en SQL y no los resuelve cambiar de lenguaje.

## 4. Viabilidad en Rust

Versiones consultadas el **1/1/2027** en la API de crates.io (`curl -s https://crates.io/api/v1/crates/<nombre>`, campos `max_stable_version` y `updated_at`) y en la documentación oficial de cada proveedor.

| Dependencia / integración actual | Equivalente en Rust | Versión vigente | Última publicación | ¿Oficial? | Riesgo |
|---|---|---|---|---|---|
| `@supabase/supabase-js` (cliente completo: base, login, archivos) | No hay cliente oficial. Piezas: `postgrest` (consultas), `supabase-auth` (login) | postgrest 1.6.0 / supabase-auth 0.10.14 | 2026-12-14 / 2025-11-15 | `postgrest` está en github.com/supabase y sus dueños en crates.io son personal de Supabase; `supabase-auth` es comunitario | **Alto.** La página oficial de client libraries de Supabase lista JS/TS, Dart, Swift, Python, C#, Kotlin y Go; **Rust no aparece** ni entre las oficiales ni entre las comunitarias. `supabase-auth` lleva 13 meses sin publicar |
| Postgres directo (si se arma un servidor propio) | `sqlx` / `tokio-postgres` | 0.9.1 / 0.7.19 | 2026-11-18 / 2026-12-03 | Comunitarios, muy usados | Bajo, pero obliga a rehacer la seguridad que hoy da RLS |
| Supabase Edge Function (`leer-factura`) | No se puede escribir en Rust: la docs dice "Edge Functions are serverless TypeScript functions", "developed using Deno", "TypeScript first and supports WASM" | — | — | Oficial (docs Supabase) | Solo vía WebAssembly dentro de TypeScript |
| `@anthropic-ai/sdk` | `anthropic` | 0.5.0 | 2026-12-22 | Sí: dueño `anthropic-crates`, repo github.com/anthropics/anthropic-sdk-rust, descripción "Anthropic's client library for the Claude API (public beta)" | Medio: **en beta pública** (0.x) |
| SheetJS `xlsx` (Excel de Núcleo) | `calamine` | 0.41.0 | 2026-12-24 | Comunitario | Bajo (solo lectura, que es lo que se usa) |
| PDF.js (texto de comprobantes) | `lopdf` / `pdf-extract` | 0.48.0 / 0.12.1 | 2026-12-04 / 2026-09-16 | Comunitarios | Medio: extraer texto de PDF escaneados y raros es donde PDF.js tiene años de ventaja; no lo probé |
| Telegram (hoy `net.http_post` desde SQL) | `teloxide` / `frankenstein` | 0.17.0 / 0.54.0 | 2025-07-11 / 2026-11-28 | Comunitarios (Telegram no publica SDK oficial para ningún lenguaje de servidor) | Bajo; `teloxide` lleva 17 meses sin publicar |
| WhatsApp | No hace falta: son enlaces `wa.me` | — | — | — | Ninguno |
| Fechas y zona horaria | `chrono` | 0.4.46 | 2026-12-10 | Comunitario | Bajo |
| Dinero exacto | `rust_decimal` | 1.43.0 | 2026-09-02 | Comunitario | Bajo |
| Front en el navegador | `leptos` / `dioxus` / `yew` (WebAssembly) | 0.8.24 / 0.7.10 / 0.23.0 | 2027-01-01 / 2026-11-27 / 2026-03-10 | Comunitarios, todos 0.x | **Alto:** APIs que todavía cambian entre versiones, y hay que reescribir las 13.457 líneas de pantallas |
| Google Apps Script (apps viejas) | **No existe.** "Apps Script is now supported by the V8 runtime that powers Chrome and Node.js" (solo JavaScript) | — | — | Oficial (docs Google, actualizada 2026-09-03) | Imposible sin migrar esas apps a otra plataforma |
| Pasarela de pagos / envíos | No aplica: la app no usa ninguna | — | — | — | — |

## 5. Qué migraron las empresas grandes y si aplica acá

Solo incluyo casos con fuente primaria leída el 1/1/2027. Un quinto caso (Cloudflare) quedó en condicional porque no pude leer el texto completo de sus resultados.

| Empresa | Qué migraron | ¿Completo o parcial? | Problema | Escala | Resultado informado | Fuente primaria |
|---|---|---|---|---|---|---|
| **Discord** | El servicio "Read States", de Go a Rust | **Parcial** (un servicio) | "every few minutes we saw large latency spikes", "because the garbage collector needed to scan the entire LRU cache" | "billions of Read States", "hundreds of thousands of cache updates per second" | "we were able to beat Go on every single performance metric" (los números están en gráficos). Advierten: "we don't think you should rewrite everything in rust just because" | Jesse Howarth, blog de Discord, 4/2/2020: https://discord.com/blog/why-discord-is-switching-from-go-to-rust |
| **Figma** | La parte sensible a rendimiento del servidor multiplayer, de TypeScript a Rust | **Parcial**: "we dropped our initial plan to rewrite our whole server in Rust and chose to focus solely on the performance-sensitive part instead"; la red siguió en Node | "unpredictable latency spikes during syncing"; el servidor era "single-threaded" | Todos los documentos abiertos de Figma | "serialization time is now over 10x faster", rendimiento multiplayer "by an order of magnitude". Contras: "Lifetimes are confusing", "Many libraries are still early" (dos librerías de compresión "had subtle correctness issues that would have resulted in data loss") | Evan Wallace (cofundador), 2/5/2018. figma.com bloqueó la lectura automática; leí la copia del propio autor ("an archived copy of a blog post that I wrote for the Figma company blog"): https://madebyevan.com/figma/rust-in-production-at-figma/ (original: https://www.figma.com/blog/rust-in-production-at-figma/) |
| **Dropbox** | El motor de sincronización de escritorio ("Sync Engine Classic" → "Nucleus", en Rust) | **Parcial** (un componente, el cliente de escritorio) | Modelo de datos: "files lacked a stable identifier that would be preserved across moves", poca capacidad de prueba | "hundreds of billions of files", "hundreds of millions of devices" | Sin números de rendimiento. Duró "over the past four years". Advierten: "in many environments it would have been a terrible idea" y que una reescritura "often requires slowing feature development" | Sujay Jayakar, dropbox.tech, 9/3/2020: https://dropbox.tech/infrastructure/rewriting-the-heart-of-our-sync-engine |
| Cloudflare (condicional) | Su proxy basado en NGINX, por Pingora (Rust) | **Parcial** (el proxy) | Pool de conexiones por proceso; C sin seguridad de memoria | "serves over 1 trillion requests a day" (verificado en el texto de la página) | El lector automático cortó la página a la mitad: "70% less CPU and 67% less memory" y reuso de conexiones "from 87.1% to 99.92%" aparecen solo en un resumen, **no verificados en el texto** | Yuchen Wu y Andrew Hauck, blog de Cloudflare, 14/9/2022: https://blog.cloudflare.com/how-we-built-pingora-the-proxy-that-connects-cloudflare-to-the-internet/ |

### ¿Su motivo aparece en esta app?

| Caso | Motivo | ¿Existe acá y a escala parecida? | Evidencia |
|---|---|---|---|
| Discord | Picos de latencia por el recolector de basura en un caché en memoria de decenas de millones de entradas | **No.** No hay un servicio propio con caché en memoria; el tiempo se va en la base | Punto 2: la base es el 96 % de lo medido en F2 |
| Figma | Servidor de un solo hilo trabado por operaciones lentas | **No.** No hay servidor propio; cada celular calcula lo suyo. El cálculo más pesado tarda 4 ms | Punto 2, js-bench |
| Dropbox | Modelo de datos sin identificadores estables y código difícil de probar | **Parcialmente** lo de "difícil de probar" (9,7 % de cobertura en el front). Pero Dropbox lo resolvió con 4 años de trabajo y miles de millones de archivos; acá se resuelve sumando tests y metiendo los SQL en la CI | Punto 1 |
| Cloudflare | Costo de CPU y memoria a un billón de pedidos por día | **No.** No hay servidores propios que pagar por CPU | Punto 0 |

**Conclusión:** la tendencia es real, pero en los cuatro casos migraron **un componente puntual**, con un problema medido de CPU, memoria o latencia **en código propio** y a una escala de millones de usuarios, y dos de ellos advierten contra reescribir todo. Lo único que se traslada a esta app es el método: medir primero y tocar solo la parte que duele, que acá resulta ser SQL.

## 6. Opciones comparadas

**Cómo estimé el esfuerzo:** a partir del tamaño (punto 1) y del ritmo real del proyecto: 104 PR mergeados en 62 días (16/10 al 17/12/2026, `gh api repos/yaakov2731/formulario-pedidos/pulls?state=closed`), con el trabajo hecho por Claude Code y aprobado por el dueño. Es un rango de orden de magnitud, no un presupuesto.

| Opción | Esfuerzo | Riesgo | Qué resuelve | Qué no resuelve |
|---|---|---|---|---|
| **(a) Dejar todo como está** | 0 | Medio y en aumento: la consulta de stock crece con la historia (54 → 155 ms de 1 a 3 años); la carrera de conteos puede corromper stock sin que nadie lo note | Nada | La lentitud futura, los conteos duplicados, las transiciones sin guardia |
| **(b) Optimizar lo actual** | **3 a 6 días** en 4 PR chicos: índices (1 migración, ~1 h + prueba), bloqueo en `contar_local`/`registrar_conteo` (~½ día con test), trigger de transiciones (~1 día con test), saldo por producto para no sumar toda la historia (~2 días), pruebas SQL en la CI (~½ día). Cálculo: cada uno es del tamaño de PR que el proyecto hizo en 1–2 días | Bajo: cambios aditivos en SQL, reversibles, con pruebas pglite que ya existen | F2 de ~88 a ~34 ms medidos (índices) y estable en el tiempo (saldos); los conteos duplicados; los saltos de estado; la regresión de los tests SQL | La latencia de red por viajes en serie (se atacaría juntando la creación de pedido en una sola función SQL, +1 día) |
| **(c) Rust solo en el módulo que más duele** | 1 a 2 semanas: el cálculo de consumo compilado a WebAssembly, más el armado para que lo cargue el navegador y el SW. Cálculo: el port de una función llevó unas horas en el spike; integrarlo a la app sin bundler ni build es lo que agrega tiempo | Medio: agrega un paso de compilación que hoy no existe y un segundo lenguaje para quien mantiene | ~3–5 ms por carga de sugerido (medido en servidor) | El 96 % del tiempo, que está en la base. **No hay un módulo propio que "duela"**: el que más duele es SQL |
| **(d) Reescritura completa** | 3 a 6 meses con funcionalidades congeladas: 13.457 líneas de pantallas a Leptos/Dioxus, o un servidor Rust nuevo que reemplace RLS y las funciones SQL; volver a escribir 328 chequeos SQL y 36 e2e. Cálculo: la app actual llevó ~2 meses de trabajo continuo (104 PR); reconstruirla en un lenguaje más lento de escribir, con librerías 0.x y sin cliente oficial de Supabase, no debería llevar menos | **Alto:** reintroducir errores ya resueltos (paginación, RLS lenta, zona horaria, duplicados); perder las apps de Apps Script, que no pueden correr Rust | Nada de lo medido que no resuelva (b) | Igual que (c), y suma servidor propio, costo y una dependencia fuerte de librerías sin soporte oficial |

## 7. Recomendación

**Opción (b): optimizar lo actual.** Es la única que ataca dónde se va el tiempo (la base) y los dos errores reales que encontré, con el menor riesgo y en días, no en meses.

Orden sugerido (cada paso es un PR chico y reversible):

1. Bloqueo por producto en `contar_local` y `registrar_conteo`, con un test de dos envíos simultáneos (el script `spike/rust/bench/carrera_contar_local.sh` ya lo reproduce).
2. Índice `movimientos(local_id, creado_en)` y el índice de cobertura para el stock (probados en `spike/rust/bench/optimizacion-prueba.sql`).
3. Sumar `verify-supabase.js` y los otros tests SQL a la CI.
4. Trigger que valide las transiciones de estado del pedido.
5. Saldo por producto (tabla de saldos o corte mensual) para que el stock no sume toda la historia.

**Qué me haría cambiar de opinión:**

- Que las mediciones en producción (logs de Supabase, ver abajo) muestren que el tiempo se va en el **código propio** del celular y no en la base o la red. Por ejemplo, más de 200 ms de CPU en un celular de gama baja en una pantalla. Aun así, el primer paso sería (c) con un solo módulo, nunca (d).
- Que aparezca un **servidor propio** con costo real de CPU o memoria (por ejemplo, si se decide dejar Supabase). Recién ahí Rust compite, contra Go o Node, por costo de operación.
- Que el volumen crezca dos órdenes de magnitud (de 5 a cientos de locales) y, después de aplicar (b), la base siga siendo el cuello. Incluso en ese caso, lo que conviene primero es escalar Postgres, no cambiar de lenguaje.

---

## Lo que no pude comprobar (baja la confianza a media)

1. **Volumen real** (pedidos por día y en el pico): no consulté la base de producción, como pediste. Para medirlo, correr esto en el SQL Editor de Supabase (solo lee):

   ```sql
   select date_trunc('day', creado_en at time zone 'America/Argentina/Buenos_Aires') as dia,
          count(*) as pedidos
   from public.ordenes_compra group by 1 order by 2 desc limit 10;
   select count(*) as movimientos, min(creado_en) as desde from public.movimientos;
   show timezone;
   ```

   Como referencia no medida por mí: notas anteriores del proyecto registran 8.891 productos (30/10/2026) y 68 pedidos enviados sin recibir (28/11/2026). Mis datos sintéticos (6.000 productos, 553.500 movimientos en un año) pueden estar por encima o por debajo del volumen real.
2. **Latencia de red** entre los celulares en los locales y Supabase, y **CPU de un celular real**: no se puede medir desde la nube (github.io y el proyecto de Supabase no son accesibles desde este entorno). Para medirlo: los logs de Supabase (`edge_logs`, campo `response.origin_time`) dan el tiempo de la base por pedido, y el panel Performance de Chrome en un celular de un encargado da el tiempo de pantalla.
3. **Errores en producción:** no tuve logs; usé los títulos de PR como indicio.
4. **Quién mantiene y su experiencia con Rust:** no lo completaste. Supuse, por las notas del proyecto, que mantiene el dueño con Claude Code y sin experiencia en Rust. Si hay un desarrollador con Rust, cambia el costo de (c) y (d), pero no dónde está el cuello de botella.
5. **Cloudflare:** los porcentajes de resultado no están verificados en el texto completo de la fuente. Figma se leyó en la copia del autor, no en figma.com.
6. **Costo de WebAssembly** al pasar datos de JS a Rust en el navegador: no lo medí.
7. **Extracción de PDF en Rust** contra PDF.js con comprobantes reales: no lo probé.
8. Los e2e de Playwright no los corrí (usan un Supabase simulado y no aportaban a la medición de tiempos).

## Cómo reproducir

```bash
# Postgres 16 local (en este contenedor: /usr/lib/postgresql/16/bin, sin instalar nada)
initdb -D /home/pgspike/data -A trust -U postgres
pg_ctl -D /home/pgspike/data -o "-p 55432 -k /home/pgspike" start
export PGHOST=/home/pgspike PGPORT=55432 PGUSER=postgres
psql -q postgres -f spike/rust/bench/stubs-supabase.sql
spike/rust/bench/setup-local.sh pedidos 365       # esquema real + datos sintéticos de 1 año
spike/rust/bench/run.sh pedidos                   # los 4 flujos
spike/rust/bench/carrera_contar_local.sh pedidos  # la carrera de conteos
psql -q pedidos -f spike/rust/bench/optimizacion-prueba.sql && spike/rust/bench/run.sh pedidos soloF2
# Prototipo
psql -Atc "select json_agg(t) from (select producto_id,tipo,cantidad,creado_en from movimientos where local_id=(select id from locales order by codigo limit 1) and creado_en >= now() - interval '28 days' and tipo in ('venta','produccion_consumo','produccion_alta','merma','uso_dia') order by creado_en, id) t" pedidos > movs28.json
(cd spike/rust && cargo build --release && TZ=UTC ./target/release/consumo-spike ../../movs28.json 500)
TZ=UTC node spike/rust/bench/js-bench.mjs movs28.json 500
```

Los tiempos varían entre corridas (por ejemplo, el stock dio 47,6 y 63,8 ms en dos corridas iniciales antes del vacuum). Por eso las comparaciones de la opción (b) se hicieron con la misma base, ya con vacuum, y tres corridas por caso.
