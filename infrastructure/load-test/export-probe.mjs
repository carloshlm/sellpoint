#!/usr/bin/env node
// ¿Una descarga frena a las cajas? Mientras la dueña baja la misma descarga varias veces seguidas,
// un cajero busca un producto cada LOOKUP_EVERY_MS y se mide cuánto tarda cada búsqueda. Antes, las
// mismas búsquedas sin descarga, para comparar.
//
// El API es un solo proceso de Node: si armar un archivo (un Excel, un PDF) lo ocupa de un jalón,
// cada petición que llega mientras tanto espera, y una búsqueda pasa por varios turnos del proceso
// (permisos, transacción, consulta). Esto mide esa espera; `cost.mjs`, el CPU de cada petición.
//
// Uso (con el entorno arriba y sembrado; sin otra carga encima):
//   node export-probe.mjs                     # el Excel de ventas del mes en curso
//   EXPORT_PATH="/reports/items/export?view=top-sold&format=xlsx" node export-probe.mjs
//
// Usa el primer negocio de tenants.json: su dueña baja la descarga y su cajero busca.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL, WORK_DIR } from "./lib.mjs";

const DATA_FILE = process.env.DATA_FILE ?? join(WORK_DIR, "tenants.json");
const today = new Date().toISOString().slice(0, 10);
const EXPORT_PATH =
  process.env.EXPORT_PATH ??
  `/reports/sales/export?format=xlsx&from=${today.slice(0, 8)}01&to=${today}`;
const ROUNDS = Number(process.env.EXPORT_ROUNDS ?? 3);
const LOOKUP_EVERY_MS = Number(process.env.LOOKUP_EVERY_MS ?? 100);
const BASELINE_MS = Number(process.env.BASELINE_S ?? 6) * 1000;

const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
const tenant = data.tenants[0];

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

// Cada petición con otra IP, como en `cost.mjs`: en serie, una sola pasaría el límite por minuto.
let sent = 0;
async function timedGet(path, token) {
  sent += 1;
  const started = performance.now();
  const response = await fetch(`${API_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Accept-Language": "es",
      "X-Forwarded-For": `10.77.${Math.floor(sent / 250) % 250}.${(sent % 250) + 1}`,
    },
  });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return performance.now() - started;
}

const owner = await login("owner");
const cashier = await login("cashier");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Búsquedas del cajero, una cada LOOKUP_EVERY_MS, hasta que `done()` diga que ya. */
async function lookups(done) {
  const times = [];
  for (let i = 0; !done(); i += 1) {
    times.push(
      await timedGet(`/pos/lookup?q=${tenant.barcodes[i % tenant.barcodes.length]}`, cashier),
    );
    await sleep(LOOKUP_EVERY_MS);
  }
  return times;
}

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  return `n=${sorted.length} · p50 ${at(0.5).toFixed(0)} · p95 ${at(0.95).toFixed(0)} · máx ${(sorted.at(-1) ?? 0).toFixed(0)} ms`;
}

const baselineStart = performance.now();
const alone = await lookups(() => performance.now() - baselineStart > BASELINE_MS);

let finished = false;
const downloads = (async () => {
  const times = [];
  for (let i = 0; i < ROUNDS; i += 1) times.push(await timedGet(EXPORT_PATH, owner));
  finished = true;
  return times;
})();
const during = await lookups(() => finished);

console.log(`Descarga: ${EXPORT_PATH}`);
console.log(`Búsquedas solas:            ${stats(alone)}`);
console.log(`Búsquedas con la descarga:  ${stats(during)}`);
console.log(
  `Cada descarga tardó:        ${(await downloads).map((ms) => `${(ms / 1000).toFixed(2)} s`).join(", ")}`,
);
