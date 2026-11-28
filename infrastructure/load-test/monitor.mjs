#!/usr/bin/env node
// El monitor de la prueba: cada INTERVAL_MS (2.5 s por omisión) anota en
// `<salida>/samples.jsonl` una muestra con
//
// - CPU y memoria de cada contenedor (`docker stats`; en una máquina de un
//   procesador, 100 % es el procesador entero);
// - el procesador de TODA la máquina (la VM de Colima o el VPS): ocupado,
//   esperando disco y robado por el hipervisor (`steal`, lo que en un VPS se
//   lleva el vecino). Sale del /proc/stat que se ve desde un contenedor, que
//   no está aislado: es el de la máquina;
// - las conexiones a Postgres (todas, las del API y cuántas están activas, en
//   transacción abierta o esperando algo que no sea al cliente) y la consulta
//   activa más larga;
// - cuánto tarda el /health del API (un SELECT 1 y un PING a Redis: si sube,
//   el event loop o el pool están saturados);
// - los reinicios y los OOM que Docker lleva contados.
//
// Además deja en `<salida>/events.jsonl` los eventos `oom`, `die` y `restart`
// de los contenedores del proyecto, tal como los da `docker events`.
//
// Uso: node monitor.mjs <directorio de salida>   (termina con Ctrl+C o SIGTERM)
//
// Sus propias llamadas (docker stats y psql) cuestan poco, pero no cero: corren
// en la misma máquina que el API. El README lo anota.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { API_URL, containers, PROJECT, restarts, run, sleep, sql } from "./lib.mjs";

const OUT = process.argv[2];
if (!OUT) {
  console.error("Uso: node monitor.mjs <directorio de salida>");
  process.exit(2);
}
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 2500);
mkdirSync(OUT, { recursive: true });
const SAMPLES = join(OUT, "samples.jsonl");
const EVENTS = join(OUT, "events.jsonl");

const UNITS = { B: 1, KB: 1e3, KIB: 1024, MB: 1e6, MIB: 1024 ** 2, GB: 1e9, GIB: 1024 ** 3 };
function megabytes(text) {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(text.trim());
  if (!match) return null;
  return (Number(match[1]) * (UNITS[match[2].toUpperCase()] ?? 1)) / 1024 ** 2;
}

async function dockerStats(names) {
  const byName = Object.fromEntries(
    Object.entries(names).map(([service, name]) => [name, service]),
  );
  const { stdout } = await run("docker", [
    "stats",
    "--no-stream",
    "--format",
    "{{json .}}",
    ...Object.values(names),
  ]);
  const result = {};
  for (const line of stdout.split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    const [used, limit] = row.MemUsage.split("/");
    result[byName[row.Name] ?? row.Name] = {
      cpu: Number.parseFloat(row.CPUPerc),
      memMB: megabytes(used),
      memLimitMB: megabytes(limit),
      pids: Number(row.PIDs),
    };
  }
  return result;
}

async function postgres() {
  const [row] = await sql(
    `SELECT count(*),
            count(*) FILTER (WHERE usename = 'sellpoint_app'),
            count(*) FILTER (WHERE usename = 'sellpoint_app' AND state = 'active'),
            count(*) FILTER (WHERE state LIKE 'idle in transaction%'),
            count(*) FILTER (WHERE state = 'active' AND wait_event_type IS NOT NULL
                                   AND wait_event_type NOT IN ('Client', 'Activity')),
            coalesce(round(max(extract(epoch FROM now() - query_start) * 1000)
                           FILTER (WHERE state = 'active' AND usename = 'sellpoint_app')), 0),
            string_agg(DISTINCT wait_event_type || ':' || wait_event, ' ')
              FILTER (WHERE state = 'active' AND wait_event_type IS NOT NULL
                            AND wait_event_type NOT IN ('Client', 'Activity'))
       FROM pg_stat_activity
      WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();`,
  );
  const [total, app, appActive, idleInTransaction, waiting, longestActiveMs, waits] = row;
  return {
    total: Number(total),
    app: Number(app),
    appActive: Number(appActive),
    idleInTransaction: Number(idleInTransaction),
    waiting: Number(waiting),
    longestActiveMs: Number(longestActiveMs),
    waits: waits || "",
  };
}

/** Los contadores de CPU de la máquina: la primera línea de /proc/stat. */
let previousCpu = null;
async function machineCpu(container) {
  const { stdout } = await run("docker", ["exec", container, "head", "-1", "/proc/stat"]);
  const [user, nice, system, idle, iowait, irq, softirq, steal] = stdout
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number);
  const now = { busy: user + nice + system + irq + softirq, idle, iowait, steal: steal ?? 0 };
  const before = previousCpu;
  previousCpu = now;
  if (!before) return null;
  const total =
    now.busy -
    before.busy +
    (now.idle - before.idle) +
    (now.iowait - before.iowait) +
    (now.steal - before.steal);
  if (total <= 0) return null;
  const share = (key) => Math.round(((now[key] - before[key]) / total) * 1000) / 10;
  return { busy: share("busy"), iowait: share("iowait"), steal: share("steal") };
}

async function health() {
  const started = performance.now();
  try {
    const response = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(10_000) });
    await response.text();
    return { ms: Math.round(performance.now() - started), status: response.status };
  } catch (error) {
    return { ms: Math.round(performance.now() - started), status: 0, error: String(error.message) };
  }
}

const events = spawn("docker", [
  "events",
  "--filter",
  `label=com.docker.compose.project=${PROJECT}`,
  "--filter",
  "event=oom",
  "--filter",
  "event=die",
  "--filter",
  "event=restart",
  "--format",
  "{{json .}}",
]);
events.stdout.on("data", (chunk) => {
  for (const line of String(chunk).split("\n").filter(Boolean)) {
    const event = JSON.parse(line);
    appendFileSync(
      EVENTS,
      `${JSON.stringify({ ms: Date.now(), action: event.Action, service: event.Actor?.Attributes?.["com.docker.compose.service"], exitCode: event.Actor?.Attributes?.exitCode })}\n`,
    );
  }
});

let stopping = false;
const stop = () => {
  stopping = true;
  events.kill();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

const names = await containers();
while (!stopping) {
  const started = Date.now();
  const sample = { ms: started };
  const [stats, pg, probe, counted, machine] = await Promise.allSettled([
    dockerStats(names),
    postgres(),
    health(),
    restarts(),
    machineCpu(names.redis ?? Object.values(names)[0]),
  ]);
  sample.stats = stats.value ?? { error: String(stats.reason) };
  sample.pg = pg.value ?? { error: String(pg.reason) };
  sample.health = probe.value;
  sample.restarts = counted.value ?? { error: String(counted.reason) };
  sample.machine = machine.value ?? null;
  appendFileSync(SAMPLES, `${JSON.stringify(sample)}\n`);
  const wait = INTERVAL_MS - (Date.now() - started);
  if (wait > 0 && !stopping) await sleep(wait);
}
