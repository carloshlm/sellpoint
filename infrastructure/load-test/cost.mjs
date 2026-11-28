#!/usr/bin/env node
// Cuánto procesador cuesta cada petición del ciclo del cajero, en el API y en
// Postgres por separado. Manda N peticiones de un tipo, una tras otra (sin
// carga encima), y lee antes y después el `cpu.stat` del cgroup de cada
// contenedor: el tiempo de CPU que de verdad gastó cada uno, sin muestreo.
//
// Sirve para saber qué parte del ciclo se come el procesador (¿el PDF? ¿la
// búsqueda?) y, con el total por venta, para estimar el techo de cualquier
// máquina: ventas por segundo ≈ (procesadores × 1000) / ms de CPU por venta.
//
// Uso (con el entorno arriba y sembrado; no lo corras durante una prueba):
//   node cost.mjs            # 200 de cada una (COST_REQUESTS)
//   COST_SET=reports node cost.mjs      # las pantallas de Reportes (20 de cada una)
//   COST_ONLY=lookup,sale COST_REQUESTS=2600 node cost.mjs   # le da 2,600 ventas más al negocio
//
// Crea ventas de verdad en el primer negocio de tenants.json (las del ticket).

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL, containers, run, WORK_DIR } from "./lib.mjs";

const N = Number(process.env.COST_REQUESTS ?? 200);
const DATA_FILE = process.env.DATA_FILE ?? join(WORK_DIR, "tenants.json");
const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
const tenant = data.tenants[0];
const names = await containers();

/** Microsegundos de CPU que lleva gastados el contenedor (cgroup v2). */
async function cpuMicros(container) {
  const { stdout } = await run("docker", ["exec", container, "cat", "/sys/fs/cgroup/cpu.stat"]);
  const match = /usage_usec (\d+)/.exec(stdout);
  if (!match) throw new Error(`Sin usage_usec en el cgroup de ${container} (¿cgroup v1?)`);
  return Number(match[1]);
}

async function login(kind) {
  const user = tenant.users.find((u) => u.kind === kind);
  const response = await fetch(`${API_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": tenant.ip },
    body: JSON.stringify({ email: user.email, password: data.password }),
  });
  if (!response.ok) throw new Error(`login ${kind}: ${response.status}`);
  return (await response.json()).accessToken;
}

const owner = await login("owner");
const cashier = await login("cashier");
// Cada petición con otra IP: en serie, una sola pasaría el límite de 300 por
// minuto del throttling (que sigue contándose igual en cada petición).
let sent = 0;
const headers = (token, extra = {}) => {
  sent += 1;
  return {
    Authorization: `Bearer ${token}`,
    "Accept-Language": "es",
    "X-Forwarded-For": `10.88.${Math.floor(sent / 250) % 250}.${(sent % 250) + 1}`,
    ...extra,
  };
};

async function call(path, token, init = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: headers(token, init.headers),
  });
  const body = await response.arrayBuffer();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${Buffer.from(body).toString()}`);
  return body;
}

const barcode = (i) => tenant.barcodes[i % tenant.barcodes.length];
const lookups = [];
const sales = [];

const kinds = {
  lookup: async (i) => {
    const body = JSON.parse(Buffer.from(await call(`/pos/lookup?q=${barcode(i)}`, cashier)));
    lookups.push(body.items[0]);
  },
  sale: async (i) => {
    const item = lookups[i % lookups.length];
    const body = await call("/pos/sales", cashier, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        paymentMethod: "card",
        lines: [{ productId: item.id, presentationId: item.matchedPresentationId, quantity: 1 }],
      }),
    });
    sales.push(JSON.parse(Buffer.from(body)).id);
  },
  ticket: (i) => call(`/pos/sales/${sales[i % sales.length]}/ticket?width=80mm`, cashier),
  history: () => call("/pos/sales?page=1&pageSize=20", cashier),
  "panel (cajero)": () =>
    Promise.all(["/pos/session", "/pos/session/totals"].map((p) => call(p, cashier))),
  "panel (dueña)": () =>
    Promise.all(
      [
        "/reports/dashboard/kpis",
        "/reports/dashboard/series",
        "/reports/dashboard/control?period=month",
        "/reports/dashboard/products?period=month",
        "/reports/dashboard/inventory",
        "/reports/dashboard/payment-methods?period=month",
        "/inventory/expiring?days=30",
      ].map((p) => call(p, owner)),
    ),
};

// Las pantallas de Reportes de la dueña y sus descargas en Excel. La página de Reportes no pide
// nada al abrirse: cada tarjeta lleva a su pantalla, que hace UNA petición con sus filtros. Se
// miden con el mes en curso y, en las más pesadas, con todo el historial: su costo crece con las
// ventas que recorren.
const today = new Date().toISOString().slice(0, 10);
const month = `from=${today.slice(0, 8)}01&to=${today}`;
const reportKinds = {
  "panel (dueña)": kinds["panel (dueña)"],
  "ventas (mes)": () => call(`/reports/sales?${month}`, owner),
  "ventas (todo)": () => call("/reports/sales", owner),
  "por producto (mes)": () => call(`/reports/sales-by-product?${month}`, owner),
  "por servicio (mes)": () => call(`/reports/sales-by-service?${month}`, owner),
  "más vendidos (mes)": () => call(`/reports/items?view=top-sold&${month}`, owner),
  "más vendidos (todo)": () => call("/reports/items?view=top-sold", owner),
  "mayor utilidad (mes)": () => call(`/reports/items?view=top-profit&${month}`, owner),
  "bajo su costo (mes)": () => call(`/reports/items?view=below-cost&${month}`, owner),
  "turnos (mes)": () => call(`/reports/shifts?${month}`, owner),
  "impuestos (mes)": () => call(`/reports/taxes?${month}`, owner),
  existencias: () => call("/reports/stock", owner),
  "excel ventas (mes)": () => call(`/reports/sales/export?format=xlsx&${month}`, owner),
  "excel más vendidos (mes)": () =>
    call(`/reports/items/export?view=top-sold&format=xlsx&${month}`, owner),
  "excel catálogo": () => call("/reports/products/export?format=xlsx", owner),
};

// COST_SET elige qué se mide: «cashier» (por omisión), el ciclo del cajero; «reports», lo de arriba.
// COST_ONLY corre solo los tipos de la lista, separados por comas: con «lookup,sale» y muchas
// peticiones sirve para darle más ventas al negocio antes de volver a medir los reportes.
const SET = process.env.COST_SET ?? "cashier";
const only = process.env.COST_ONLY?.split(",").map((name) => name.trim());
const selected = Object.entries(SET === "reports" ? reportKinds : kinds).filter(
  ([kind]) => !only || only.includes(kind),
);

const result = {};
for (const [kind, request] of selected) {
  const count =
    SET === "reports"
      ? Math.max(10, Math.round(N / 10))
      : kind.startsWith("panel")
        ? Math.max(10, Math.round(N / 4))
        : N;
  await request(0);
  const apiBefore = await cpuMicros(names.api);
  const pgBefore = await cpuMicros(names.postgres);
  const started = performance.now();
  for (let i = 0; i < count; i += 1) await request(i);
  const wall = performance.now() - started;
  const api = ((await cpuMicros(names.api)) - apiBefore) / 1000 / count;
  const pg = ((await cpuMicros(names.postgres)) - pgBefore) / 1000 / count;
  result[kind] = {
    count,
    apiMs: +api.toFixed(2),
    pgMs: +pg.toFixed(2),
    wallMs: +(wall / count).toFixed(1),
  };
  console.log(
    `${kind.padEnd(16)} ${String(count).padStart(4)} × · API ${api.toFixed(2)} ms · Postgres ${pg.toFixed(2)} ms · reloj ${(wall / count).toFixed(1)} ms`,
  );
}

if (SET !== "cashier" || only) {
  // Sin el ciclo completo no hay ciclo que sumar: solo los números de cada tipo.
  console.log(JSON.stringify({ requests: result }));
  process.exit(0);
}

// El ciclo medio de la prueba: búsqueda + venta + ticket, y 1 de cada 5 vueltas
// el panel (la mitad dueña, la mitad cajero... aproximado) o el historial.
const cycle = (key) =>
  result.lookup[key] +
  result.sale[key] +
  result.ticket[key] +
  0.1 * result.history[key] +
  0.05 * result["panel (dueña)"][key] +
  0.05 * result["panel (cajero)"][key];
console.log(
  `\nCiclo medio de un cajero: API ${cycle("apiMs").toFixed(1)} ms + Postgres ${cycle("pgMs").toFixed(1)} ms de CPU`,
);
console.log(
  JSON.stringify({ requests: result, cycle: { apiMs: cycle("apiMs"), pgMs: cycle("pgMs") } }),
);
