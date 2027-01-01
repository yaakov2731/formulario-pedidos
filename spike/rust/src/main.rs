// Spike aislado: port a Rust de la parte 1 de consumoPorProducto (stock/js/sugerido.js), el cálculo propio más pesado
// del flujo "calcular stock / pedido sugerido". Misma entrada (JSON de f2_movs28.sql), misma regla:
// salidas negativas de las últimas 4 semanas (sin hoy), total y primer día por producto.
// Sirve solo para comparar tiempos contra el JS original. No se usa en la app.
// Uso: cargo run --release -- <movs.json> [repeticiones]   (correr con TZ=UTC, igual que el JS, para comparar)
use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Instant;

#[derive(Deserialize)]
struct Mov {
    producto_id: String,
    tipo: String,
    cantidad: f64,
    creado_en: String,
}

const SALIDAS: [&str; 4] = ["venta", "produccion_consumo", "merma", "uso_dia"];
const VENTANA: i64 = 28;

struct Consumo {
    total: f64,
    dias: i64,
}

fn consumo_por_producto(movs: &[Mov], hoy: NaiveDate) -> HashMap<&str, Consumo> {
    let desde = hoy - Duration::days(VENTANA);
    let mut total: HashMap<&str, f64> = HashMap::new();
    let mut primera: HashMap<&str, NaiveDate> = HashMap::new();
    for m in movs {
        if !SALIDAS.contains(&m.tipo.as_str()) || !(m.cantidad < 0.0) {
            continue;
        }
        let d = DateTime::parse_from_rfc3339(&m.creado_en)
            .map(|t| t.with_timezone(&Utc).date_naive())
            .unwrap_or(hoy);
        if d < desde || d >= hoy {
            continue;
        }
        *total.entry(m.producto_id.as_str()).or_insert(0.0) -= m.cantidad;
        let p = primera.entry(m.producto_id.as_str()).or_insert(d);
        if d < *p {
            *p = d;
        }
    }
    total
        .into_iter()
        .map(|(id, t)| (id, Consumo { total: t, dias: (hoy - primera[id]).num_days() }))
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let txt = std::fs::read_to_string(&args[1]).expect("no se pudo leer el JSON");
    // Postgres devuelve creado_en sin "T" y con "+00:00"; se normaliza a RFC 3339.
    let mut movs: Vec<Mov> = serde_json::from_str(&txt).expect("JSON inválido");
    for m in movs.iter_mut() {
        m.creado_en = m.creado_en.replacen(' ', "T", 1);
    }
    let n: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(200);
    let hoy = Utc::now().date_naive();
    for _ in 0..20 {
        consumo_por_producto(&movs, hoy);
    }
    let mut t = Vec::with_capacity(n);
    let mut productos = 0;
    for _ in 0..n {
        let t0 = Instant::now();
        let r = consumo_por_producto(&movs, hoy);
        t.push(t0.elapsed().as_secs_f64() * 1000.0);
        productos = r.len();
    }
    t.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let r = consumo_por_producto(&movs, hoy);
    let tot: f64 = r.values().map(|c| c.total).sum();
    let _dias: i64 = r.values().map(|c| c.dias).sum();
    println!(
        "{{\"movimientos\":{},\"productos\":{},\"total_consumido\":{},\"mediana_ms\":{:.3},\"p95_ms\":{:.3}}}",
        movs.len(),
        productos,
        tot,
        t[n / 2],
        t[(n as f64 * 0.95) as usize]
    );
}
