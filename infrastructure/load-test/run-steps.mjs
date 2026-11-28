#!/usr/bin/env node
// La prueba por escalones: corre `scenario.js` con 5, 10, 20, 40… cajeros, un
// escalón por corrida de k6, con el monitor encendido todo el tiempo, y se
// detiene en el primer escalón que rompe:
//
// - p95 de la venta mayor a SALE_P95_LIMIT_MS (1000), o
// - más de ERROR_RATE_LIMIT (1 %) de peticiones con error, o
// - un contenedor que se reinició o se quedó sin memoria (OOM).
//
// Al final escribe en el directorio de resultados `results.json` y
// `results.md` (la tabla por escalón) y la imprime. Cada escalón deja además
// su resumen de k6 (`step-NNN.json`) y su salida (`step-NNN.log`).
//
// Variables (todas opcionales):
//   STEPS              escalones, separados por comas (5,10,20,40,60,80,100,130,160,200,250,300)
//   STEP_DURATION      cuánto dura cada escalón (3m)
//   WARMUP_S           segundos del arranque que no cuentan (30)
//   STEP_PAUSE_S       respiro entre escalones (20)
//   SALE_P95_LIMIT_MS  el corte por lentitud (1000)
//   ERROR_RATE_LIMIT   el corte por errores (0.01)
//   KEEP_GOING         1 = no detenerse al romper (para ver cómo se degrada)
//   BROKEN_STEPS_MAX   cuántos escalones rotos correr antes de parar (1); con 2, corre
//                      uno más después del primero que rompe, para ver la caída
//   RESULTS_DIR        dónde escribir (<trabajo>/results/<fecha>)
//   DATA_FILE, API_URL y las de scenario.js (PERIOD_MIN_S, ITEMS_PER_SALE…) se pasan a k6.

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL, HERE, restarts, sleep, WORK_DIR } from "./lib.mjs";

const STEPS = (process.env.STEPS ?? "5,10,20,40,60,80,100,130,160,200,250,300")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => value > 0);
const STEP_DURATION = process.env.STEP_DURATION ?? "3m";
const WARMUP_S = Number(process.env.WARMUP_S ?? 30);
const STEP_PAUSE_S = Number(process.env.STEP_PAUSE_S ?? 20);
const SALE_P95_LIMIT_MS = Number(process.env.SALE_P95_LIMIT_MS ?? 1000);
const ERROR_RATE_LIMIT = Number(process.env.ERROR_RATE_LIMIT ?? 0.01);
const KEEP_GOING = process.env.KEEP_GOING === "1";
// En Vultr se quiso ver uno o dos escalones pasado el corte sin dejar correr todos
// los que siguen (con KEEP_GOING, a 1 vCPU, cada escalón roto tarda y no enseña más).
const BROKEN_STEPS_MAX = KEEP_GOING
  ? Number.POSITIVE_INFINITY
  : Number(process.env.BROKEN_STEPS_MAX ?? 1);
const DATA_FILE = process.env.DATA_FILE ?? join(WORK_DIR, "tenants.json");
const RESULTS_DIR =
  process.env.RESULTS_DIR ??
  join(WORK_DIR, "results", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
/** Las variables del escenario que se pasan tal cual a k6 si vienen en el entorno. */
const PASSTHROUGH = [
  "PERIOD_MIN_S",
  "PERIOD_MAX_S",
  "EXTRA_EVERY",
  "ITEMS_PER_SALE",
  "TICKET_WIDTH",
];

const durationS = (() => {
  const match = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(STEP_DURATION);
  if (!match) throw new Error(`STEP_DURATION inválida: ${STEP_DURATION}`);
  return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]];
})();

if (!existsSync(DATA_FILE)) throw new Error(`Falta ${DATA_FILE}: corre primero seed.mjs`);
mkdirSync(RESULTS_DIR, { recursive: true });

// ── Agregados ───────────────────────────────────────────────────────────────

const quantile = (values, q) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const average = (values) =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const maximum = (values) => (values.length === 0 ? null : Math.max(...values));

function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Lo que vio el monitor entre `from` y `to` (milisegundos). */
function monitorWindow(from, to) {
  const samples = readJsonl(join(RESULTS_DIR, "samples.jsonl")).filter(
    (s) => s.ms >= from && s.ms <= to,
  );
  const series = (pick) =>
    samples.map(pick).filter((v) => typeof v === "number" && !Number.isNaN(v));
  const container = (service) => ({
    cpuAvg: average(series((s) => s.stats?.[service]?.cpu)),
    cpuMax: maximum(series((s) => s.stats?.[service]?.cpu)),
    memMaxMB: maximum(series((s) => s.stats?.[service]?.memMB)),
    memLimitMB: maximum(series((s) => s.stats?.[service]?.memLimitMB)),
  });
  const waits = new Set(
    samples.flatMap((s) => (s.pg?.waits ? s.pg.waits.split(" ") : [])).filter(Boolean),
  );
  return {
    samples: samples.length,
    machine: {
      busyAvg: average(series((s) => s.machine?.busy)),
      busyMax: maximum(series((s) => s.machine?.busy)),
      iowaitAvg: average(series((s) => s.machine?.iowait)),
      stealAvg: average(series((s) => s.machine?.steal)),
    },
    api: container("api"),
    postgres: container("postgres"),
    redis: container("redis"),
    pg: {
      appMax: maximum(series((s) => s.pg?.app)),
      appActiveAvg: average(series((s) => s.pg?.appActive)),
      appActiveMax: maximum(series((s) => s.pg?.appActive)),
      totalMax: maximum(series((s) => s.pg?.total)),
      waitingMax: maximum(series((s) => s.pg?.waiting)),
      longestActiveMs: maximum(series((s) => s.pg?.longestActiveMs)),
      waits: [...waits].join(" "),
    },
    healthP95: quantile(
      series((s) => s.health?.ms),
      0.95,
    ),
    healthFailures: samples.filter((s) => s.health && s.health.status !== 200).length,
  };
}

/** Los valores de una métrica en el resumen de k6 (export clásico o el nuevo). */
function metric(summary, name) {
  const value = summary.metrics?.[name];
  if (!value) return null;
  return value.values ?? value;
}

function trend(summary, name) {
  const m = metric(summary, name);
  if (!m || m.count === 0) return { p50: null, p95: null, count: 0 };
  return { p50: m.med ?? null, p95: m["p(95)"] ?? null, count: m.count ?? null };
}

// ── Un escalón ──────────────────────────────────────────────────────────────

function k6(vus, summaryFile, logFile) {
  const args = [
    "run",
    "--quiet",
    "--no-color",
    "--summary-export",
    summaryFile,
    "-e",
    `DATA_FILE=${DATA_FILE}`,
    "-e",
    `API_URL=${API_URL}`,
    "-e",
    `VUS=${vus}`,
    "-e",
    `DURATION=${STEP_DURATION}`,
    "-e",
    `WARMUP_S=${WARMUP_S}`,
    ...PASSTHROUGH.flatMap((key) => (process.env[key] ? ["-e", `${key}=${process.env[key]}`] : [])),
    join(HERE, "scenario.js"),
  ];
  return new Promise((resolvePromise, reject) => {
    const log = createWriteStream(logFile);
    const child = spawn("k6", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    child.on("error", reject);
    child.on("close", (code) => {
      log.end();
      resolvePromise(code);
    });
  });
}

const fmt = (value, digits = 0) =>
  value === null || value === undefined ? "–" : Number(value).toFixed(digits);
const pair = (t) => `${fmt(t.p50)} / ${fmt(t.p95)}`;

function line(step) {
  return [
    `${String(step.vus).padStart(4)} cajeros`,
    `${fmt(step.salesPerMinute, 1)} ventas/min`,
    `venta ${pair(step.sale)} ms`,
    `errores ${fmt(step.errorRate * 100, 2)} %`,
    `CPU máquina ${fmt(step.monitor.machine.busyAvg)} % api ${fmt(step.monitor.api.cpuAvg)} % pg ${fmt(step.monitor.postgres.cpuAvg)} %`,
    `mem api ${fmt(step.monitor.api.memMaxMB)} MB`,
    `pg activas ≤${fmt(step.monitor.pg.appActiveMax)}`,
    step.broke ? `ROMPE: ${step.reasons.join("; ")}` : "ok",
  ].join(" · ");
}

function table(steps) {
  const header = [
    "Cajeros",
    "Ventas/min",
    "Búsqueda p50/p95",
    "Venta p50/p95",
    "Ticket p50/p95",
    "Panel p50/p95",
    "Historial p50/p95",
    "Errores",
    "CPU máquina prom/máx",
    "CPU api prom/máx",
    "CPU pg prom/máx",
    "CPU redis prom",
    "Mem api máx",
    "Mem pg máx",
    "Mem redis máx",
    "Conexiones pg (API / activas máx)",
    "/health p95",
    "Reinicios/OOM",
  ];
  const rows = steps.map((s) => [
    s.vus,
    fmt(s.salesPerMinute, 1),
    pair(s.lookup),
    pair(s.sale),
    pair(s.ticket),
    pair(s.panel),
    pair(s.history),
    `${fmt(s.errorRate * 100, 2)} %`,
    `${fmt(s.monitor.machine?.busyAvg)} / ${fmt(s.monitor.machine?.busyMax)} %`,
    `${fmt(s.monitor.api.cpuAvg)} / ${fmt(s.monitor.api.cpuMax)} %`,
    `${fmt(s.monitor.postgres.cpuAvg)} / ${fmt(s.monitor.postgres.cpuMax)} %`,
    `${fmt(s.monitor.redis.cpuAvg)} %`,
    `${fmt(s.monitor.api.memMaxMB)} MB`,
    `${fmt(s.monitor.postgres.memMaxMB)} MB`,
    `${fmt(s.monitor.redis.memMaxMB)} MB`,
    `${fmt(s.monitor.pg.appMax)} / ${fmt(s.monitor.pg.appActiveMax)}`,
    `${fmt(s.monitor.healthP95)} ms`,
    s.restartsOrOom,
  ]);
  return [header, header.map(() => "---"), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

// ── La corrida ──────────────────────────────────────────────────────────────

async function main() {
  console.log(`Resultados en ${RESULTS_DIR}`);
  console.log(
    `Escalones: ${STEPS.join(", ")} · ${STEP_DURATION} cada uno (cuentan desde el segundo ${WARMUP_S}) · API ${API_URL}`,
  );
  const monitor = spawn(process.execPath, [join(HERE, "monitor.mjs"), RESULTS_DIR], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  await sleep(5000);

  const steps = [];
  try {
    for (const vus of STEPS) {
      const name = `step-${String(vus).padStart(3, "0")}`;
      const before = await restarts();
      const started = Date.now();
      const code = await k6(
        vus,
        join(RESULTS_DIR, `${name}.json`),
        join(RESULTS_DIR, `${name}.log`),
      );
      const ended = Date.now();
      const after = await restarts();

      const summary = existsSync(join(RESULTS_DIR, `${name}.json`))
        ? JSON.parse(readFileSync(join(RESULTS_DIR, `${name}.json`), "utf8"))
        : { metrics: {} };
      const errors = metric(summary, "errors");
      const sales = metric(summary, "sales_ok");
      const events = readJsonl(join(RESULTS_DIR, "events.jsonl")).filter(
        (e) => e.ms >= started && e.ms <= ended,
      );
      const restarted = Object.keys(after).filter(
        (service) =>
          after[service].restarts > (before[service]?.restarts ?? 0) ||
          after[service].startedAt !== before[service]?.startedAt ||
          after[service].oomKilled,
      );
      const ooms = events.filter((e) => e.action === "oom").map((e) => e.service);
      // La ventana que cuenta: del fin del calentamiento al fin de la duración,
      // desde el arranque del escenario que anota scenario.js en su salida (el
      // inicio de sesión de `setup` va antes y no cuenta).
      const log = readFileSync(join(RESULTS_DIR, `${name}.log`), "utf8");
      const scenarioStart = Number(/SCENARIO_START (\d+)/.exec(log)?.[1] ?? started);
      const step = {
        vus,
        k6ExitCode: code,
        startedAt: new Date(started).toISOString(),
        endedAt: new Date(ended).toISOString(),
        lookup: trend(summary, "lookup_ms"),
        sale: trend(summary, "sale_ms"),
        ticket: trend(summary, "ticket_ms"),
        panel: trend(summary, "panel_ms"),
        panelOwner: trend(summary, "panel_ms{who:owner}"),
        panelCashier: trend(summary, "panel_ms{who:cashier}"),
        history: trend(summary, "history_ms"),
        cycle: trend(summary, "cycle_ms"),
        errorRate: errors?.value ?? errors?.rate ?? 0,
        errorsByName: Object.fromEntries(
          ["lookup", "sale", "ticket", "panel", "history"].map((n) => [
            n,
            metric(summary, `errors{name:${n}}`)?.value ??
              metric(summary, `errors{name:${n}}`)?.rate ??
              0,
          ]),
        ),
        sales: sales?.count ?? 0,
        salesPerMinute: (sales?.count ?? 0) / ((durationS - WARMUP_S) / 60),
        offeredPerMinute:
          (vus * 60) /
          ((Number(process.env.PERIOD_MIN_S ?? 20) + Number(process.env.PERIOD_MAX_S ?? 30)) / 2),
        monitor: monitorWindow(scenarioStart + WARMUP_S * 1000, scenarioStart + durationS * 1000),
        restarted,
        ooms,
        restartsOrOom:
          restarted.length || ooms.length
            ? [...new Set([...restarted, ...ooms.map((s) => `${s} (OOM)`)])].join(", ")
            : "no",
      };
      step.reasons = [];
      if (step.sale.p95 === null) step.reasons.push(`k6 no dejó cifras (salida ${code})`);
      if (step.sale.p95 !== null && step.sale.p95 > SALE_P95_LIMIT_MS) {
        step.reasons.push(`p95 de la venta ${fmt(step.sale.p95)} ms`);
      }
      if (step.errorRate > ERROR_RATE_LIMIT) {
        step.reasons.push(`${fmt(step.errorRate * 100, 2)} % de errores`);
      }
      if (step.restarted.length || step.ooms.length) {
        step.reasons.push(`reinicio/OOM: ${step.restartsOrOom}`);
      }
      step.broke = step.reasons.length > 0;
      steps.push(step);
      console.log(line(step));
      writeFileSync(join(RESULTS_DIR, "results.json"), `${JSON.stringify(steps, null, 2)}\n`);
      if (steps.filter((s) => s.broke).length >= BROKEN_STEPS_MAX) break;
      await sleep(STEP_PAUSE_S * 1000);
    }
  } finally {
    monitor.kill("SIGTERM");
  }

  const firstBroken = steps.find((s) => s.broke);
  const lastGood = [...steps]
    .reverse()
    .find((s) => !s.broke && (!firstBroken || s.vus < firstBroken.vus));
  const markdown = [
    `# Prueba de carga por escalones`,
    "",
    `- API: ${API_URL} · datos: ${DATA_FILE}`,
    `- Escalones de ${STEP_DURATION}; cuentan desde el segundo ${WARMUP_S}. Tiempos en ms (p50 / p95).`,
    `- Corte: p95 de la venta > ${SALE_P95_LIMIT_MS} ms, errores > ${ERROR_RATE_LIMIT * 100} %, o un reinicio/OOM.`,
    "",
    table(steps),
    "",
    lastGood
      ? `**Último escalón sano:** ${lastGood.vus} cajeros a la vez, ${fmt(lastGood.salesPerMinute, 1)} ventas por minuto (p95 de la venta: ${fmt(lastGood.sale.p95)} ms).`
      : "**Ningún escalón quedó sano.**",
    firstBroken
      ? `**Primer escalón que rompe:** ${firstBroken.vus} cajeros: ${firstBroken.reasons.join("; ")}.`
      : "**Ningún escalón rompió** (subir STEPS para encontrar el techo).",
    "",
  ].join("\n");
  writeFileSync(join(RESULTS_DIR, "results.md"), markdown);
  console.log(`\n${markdown}`);
}

await main();
