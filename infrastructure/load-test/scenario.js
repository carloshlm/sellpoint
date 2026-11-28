// El escenario de k6: N cajeros cobrando a la vez durante un escalón.
//
// Cada cajero simulado (un VU) repite, cada 20 a 30 segundos (al azar): busca
// un producto por su código de barras en la caja, cobra la venta e imprime su
// ticket (el PDF). Más o menos una de cada cinco vueltas, además, abre el panel
// o el historial de ventas, como lo pide la pantalla:
//
// - El panel de la dueña (permiso `reports:read`) pide a la vez los seis datos
//   del tablero y las caducidades; el de un cajero, su turno y su arqueo.
// - El historial pide la primera página de 20 ventas.
//
// La pausa se cuenta de inicio a inicio: si el servidor tarda, el cajero
// también espera, como en el mostrador. La primera vuelta de cada VU arranca
// en un momento al azar para que no lleguen todos en el mismo segundo.
//
// Solo cuentan las peticiones hechas entre WARMUP_S y DURATION: el arranque y
// el cierre del escalón quedan fuera de las cifras.
//
// Lo corre `run-steps.mjs`, un escalón por corrida. Para una prueba suelta:
//   k6 run -e DATA_FILE=<trabajo>/tenants.json -e VUS=2 -e DURATION=1m scenario.js
//
// Variables (-e):
//   DATA_FILE       lo que escribió seed.mjs (obligatoria; ruta absoluta)
//   API_URL         el API                          (http://127.0.0.1:3900)
//   VUS             cajeros a la vez                (5)
//   DURATION        cuánto dura el escalón          (3m)
//   WARMUP_S        segundos que no cuentan          (30)
//   PERIOD_MIN_S    pausa mínima entre ventas       (20)
//   PERIOD_MAX_S    pausa máxima entre ventas       (30)
//   EXTRA_EVERY     una de cada N vueltas abre el panel o el historial (5)
//   ITEMS_PER_SALE  productos por venta: «1» o un rango «1-3» (1)
//   TICKET_WIDTH    58mm u 80mm                     (80mm)

import { sleep } from "k6";
import { SharedArray } from "k6/data";
import exec from "k6/execution";
import http from "k6/http";
import { Counter, Rate, Trend } from "k6/metrics";

const API_URL = __ENV.API_URL || "http://127.0.0.1:3900";
const VUS = Number(__ENV.VUS || 5);
const DURATION = __ENV.DURATION || "3m";
const WARMUP_S = Number(__ENV.WARMUP_S || 30);
const PERIOD_MIN_S = Number(__ENV.PERIOD_MIN_S || 20);
const PERIOD_MAX_S = Number(__ENV.PERIOD_MAX_S || 30);
const EXTRA_EVERY = Number(__ENV.EXTRA_EVERY || 5);
const TICKET_WIDTH = __ENV.TICKET_WIDTH || "80mm";
const [ITEMS_MIN, ITEMS_MAX] = (__ENV.ITEMS_PER_SALE || "1").split("-").map(Number);
const DATA_FILE = __ENV.DATA_FILE;

if (!DATA_FILE) throw new Error("Falta -e DATA_FILE=<ruta absoluta de tenants.json>");

/** «90s», «3m», «1h» → segundos. */
function seconds(text) {
  const match = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(text);
  if (!match) throw new Error(`No entiendo la duración «${text}»`);
  return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]];
}
const DURATION_S = seconds(DURATION);

const tenants = new SharedArray("tenants", () => JSON.parse(open(DATA_FILE)).tenants);
const meta = new SharedArray("meta", () => [{ password: JSON.parse(open(DATA_FILE)).password }]);

/**
 * Quién vende, en el orden en que se reparten los VU: primero una persona por
 * negocio, después la segunda de cada uno, etc., alternando dueñas y cajeros.
 * Con más VU que personas, una persona tiene dos terminales (el mismo turno).
 */
function sellersInOrder() {
  const order = [];
  const longest = Math.max(...tenants.map((t) => t.users.length));
  for (let round = 0; round < longest; round += 1) {
    for (let t = 0; t < tenants.length; t += 1) {
      const users = tenants[t].users;
      if (round < users.length) {
        const user = users[(round + t) % users.length];
        order.push({ tenant: t, email: user.email, kind: user.kind });
      }
    }
  }
  return order;
}
const SELLERS = sellersInOrder();

export const options = {
  setupTimeout: "15m",
  scenarios: {
    cashiers: {
      executor: "constant-vus",
      vus: VUS,
      duration: DURATION,
      gracefulStop: "40s",
    },
  },
  // La regla de corte de la prueba: p95 de la venta bajo 1 s y menos de 1 % de
  // errores. Las demás solo están para que el resumen las desglose.
  thresholds: {
    sale_ms: ["p(95)<1000"],
    errors: ["rate<0.01"],
    "errors{name:lookup}": ["rate<=1"],
    "errors{name:sale}": ["rate<=1"],
    "errors{name:ticket}": ["rate<=1"],
    "errors{name:panel}": ["rate<=1"],
    "errors{name:history}": ["rate<=1"],
    "panel_ms{who:owner}": ["max>=0"],
    "panel_ms{who:cashier}": ["max>=0"],
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max", "count"],
};

const lookupMs = new Trend("lookup_ms", true);
const saleMs = new Trend("sale_ms", true);
const ticketMs = new Trend("ticket_ms", true);
const panelMs = new Trend("panel_ms", true);
const historyMs = new Trend("history_ms", true);
const cycleMs = new Trend("cycle_ms", true);
const errors = new Rate("errors");
const salesOk = new Counter("sales_ok");

/** Lo que el API sí cuenta, según la ventana del escalón. */
function measuring() {
  const elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  return elapsed >= WARMUP_S && elapsed <= DURATION_S;
}

let reported = 0;
function record(name, trend, response, ok, value) {
  if (!measuring()) return;
  trend.add(value ?? response.timings.duration);
  errors.add(!ok, { name });
  if (!ok && reported < 3) {
    reported += 1;
    console.warn(
      `VU ${exec.vu.idInTest} ${name}: ${response.status} ${String(response.body || response.error).slice(0, 200)}`,
    );
  }
}

function uuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function headersFor(tenant, token, extra) {
  return Object.assign(
    {
      Authorization: `Bearer ${token}`,
      "Accept-Language": "es",
      // La IP del negocio, como la pasaría nginx-edge (ver docker-compose.yml).
      "X-Forwarded-For": tenant.ip,
    },
    extra,
  );
}

/** Inicia sesión con quienes van a vender en este escalón, de cinco en cinco. */
export function setup() {
  const people = SELLERS.slice(0, Math.min(VUS, SELLERS.length));
  const tokens = [];
  for (let from = 0; from < people.length; from += 5) {
    const batch = people.slice(from, from + 5).map((seller) => ({
      method: "POST",
      url: `${API_URL}/auth/login`,
      body: JSON.stringify({ email: seller.email, password: meta[0].password }),
      params: {
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": tenants[seller.tenant].ip,
        },
        tags: { name: "login" },
      },
    }));
    for (const [i, response] of http.batch(batch).entries()) {
      if (response.status !== 200) {
        throw new Error(
          `No pude entrar como ${people[from + i].email}: ${response.status} ${response.body}`,
        );
      }
      tokens.push(response.json("accessToken"));
    }
  }
  return { tokens };
}

function panel(tenant, seller, token) {
  const headers = headersFor(tenant, token);
  const paths =
    seller.kind === "owner"
      ? [
          "/reports/dashboard/kpis",
          "/reports/dashboard/series",
          "/reports/dashboard/control?period=month",
          "/reports/dashboard/products?period=month",
          "/reports/dashboard/inventory",
          "/reports/dashboard/payment-methods?period=month",
          "/inventory/expiring?days=30",
        ]
      : ["/pos/session", "/pos/session/totals"];
  const started = Date.now();
  const responses = http.batch(
    paths.map((path) => ({
      method: "GET",
      url: `${API_URL}${path}`,
      params: { headers, tags: { name: `panel ${path.split("?")[0]}` } },
    })),
  );
  const wall = Date.now() - started;
  const ok = responses.every((r) => r.status === 200);
  const failed = responses.find((r) => r.status !== 200) ?? responses[0];
  if (measuring()) {
    panelMs.add(wall, { who: seller.kind });
    errors.add(!ok, { name: "panel" });
    if (!ok && reported < 3) {
      reported += 1;
      console.warn(
        `VU ${exec.vu.idInTest} panel: ${failed.status} ${String(failed.body).slice(0, 200)}`,
      );
    }
  }
}

function history(tenant, token) {
  const response = http.get(`${API_URL}/pos/sales?page=1&pageSize=20`, {
    headers: headersFor(tenant, token),
    tags: { name: "history" },
  });
  record("history", historyMs, response, response.status === 200);
}

function pace(started, target) {
  const elapsed = (Date.now() - started) / 1000;
  if (elapsed < target) sleep(target - elapsed);
}

export default function (data) {
  const slot = (exec.vu.idInTest - 1) % data.tokens.length;
  const seller = SELLERS[slot];
  const token = data.tokens[slot];
  const tenant = tenants[seller.tenant];

  if (exec.vu.iterationInScenario === 0) {
    // run-steps.mjs lee esta línea para alinear el monitor con la ventana que cuenta.
    if (exec.vu.idInTest === 1) console.log(`SCENARIO_START ${exec.scenario.startTime}`);
    sleep(Math.random() * PERIOD_MAX_S);
  }
  const started = Date.now();
  const target = PERIOD_MIN_S + Math.random() * (PERIOD_MAX_S - PERIOD_MIN_S);

  // 1. Escanear: un producto por línea, por su código de barras.
  const count = ITEMS_MIN + Math.floor(Math.random() * ((ITEMS_MAX || ITEMS_MIN) - ITEMS_MIN + 1));
  const lines = [];
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const barcode = tenant.barcodes[Math.floor(Math.random() * tenant.barcodes.length)];
    const response = http.get(`${API_URL}/pos/lookup?q=${barcode}`, {
      headers: headersFor(tenant, token),
      tags: { name: "lookup" },
    });
    const item = response.status === 200 ? response.json("items.0") : null;
    record("lookup", lookupMs, response, item !== null && item !== undefined);
    if (!item) return pace(started, target);
    const presentation = item.presentations.find((p) => p.id === item.matchedPresentationId);
    const quantity = 1 + Math.floor(Math.random() * 2);
    lines.push({
      productId: item.id,
      ...(item.matchedPresentationId && { presentationId: item.matchedPresentationId }),
      quantity,
    });
    total += Number(presentation?.price ?? 0) * quantity;
  }

  // 2. Cobrar. Efectivo con lo que el cliente da (para el cambio), tarjeta o transferencia.
  const draw = Math.random();
  const paymentMethod = draw < 0.55 ? "cash" : draw < 0.9 ? "card" : "transfer";
  const body = {
    paymentMethod,
    lines,
    ...(paymentMethod === "cash" && { cashReceived: Math.ceil((total * 1.2 + 1) / 50) * 50 }),
  };
  const sale = http.post(`${API_URL}/pos/sales`, JSON.stringify(body), {
    headers: headersFor(tenant, token, {
      "Content-Type": "application/json",
      "Idempotency-Key": uuid(),
    }),
    tags: { name: "sale" },
  });
  const sold = sale.status === 201;
  record("sale", saleMs, sale, sold);
  if (!sold) return pace(started, target);
  if (measuring()) salesOk.add(1);

  // 3. El ticket, en PDF (el cuerpo no se guarda: basta con saber que llegó).
  const ticket = http.get(`${API_URL}/pos/sales/${sale.json("id")}/ticket?width=${TICKET_WIDTH}`, {
    headers: headersFor(tenant, token),
    tags: { name: "ticket" },
    responseType: "none",
  });
  const printed =
    ticket.status === 200 && String(ticket.headers["Content-Type"]).includes("application/pdf");
  record("ticket", ticketMs, ticket, printed);
  if (measuring()) cycleMs.add(Date.now() - started);

  // 4. De vez en cuando, el panel o el historial.
  if (Math.random() < 1 / EXTRA_EVERY) {
    if (Math.random() < 0.5) panel(tenant, seller, token);
    else history(tenant, token);
  }

  pace(started, target);
}
