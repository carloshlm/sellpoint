// Lo que comparten la siembra, el monitor y el corredor de escalones: dónde
// vive el directorio de trabajo, cómo se llama a `docker compose` con el `.env`
// de la prueba y cómo se le manda una sentencia a Postgres.
//
// Sin dependencias: Node 22 trae `fetch` y todo lo demás que se usa aquí.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const WORK_DIR = resolve(process.env.LOADTEST_WORK_DIR ?? join(HERE, ".work"));
export const ENV_FILE = join(WORK_DIR, ".env");
export const COMPOSE_FILE = join(HERE, "docker-compose.yml");

/** El `.env` de la prueba como objeto, más lo que venga en el entorno del proceso. */
export function readEnv() {
  if (!existsSync(ENV_FILE)) {
    throw new Error(`Falta ${ENV_FILE}: corre primero scripts/prepare-env.sh`);
  }
  const values = {};
  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values[match[1]] = match[2];
  }
  for (const key of Object.keys(values)) {
    if (process.env[key] !== undefined) values[key] = process.env[key];
  }
  return values;
}

export const ENV = readEnv();
export const PROJECT = ENV.LOADTEST_PROJECT ?? "sellpoint-loadtest";
export const API_URL =
  process.env.API_URL ?? `http://${ENV.API_BIND ?? "127.0.0.1"}:${ENV.API_PORT ?? "3900"}`;

/** Corre un comando y devuelve su salida; rechaza si termina con error. */
export function run(command, args, { input, allowFailure = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 && !allowFailure) {
        reject(new Error(`${command} ${args.join(" ")} terminó con ${code}:\n${stderr}${stdout}`));
      } else {
        resolvePromise({ code, stdout, stderr });
      }
    });
    child.stdin.end(input ?? "");
  });
}

/** `docker compose` con el proyecto, el `.env` y el compose de la prueba. */
export function compose(args, options) {
  return run(
    "docker",
    ["compose", "-p", PROJECT, "--env-file", ENV_FILE, "-f", COMPOSE_FILE, ...args],
    options,
  );
}

/**
 * Una o varias sentencias contra la base de la prueba, como superusuario y por
 * `psql` dentro del contenedor (Postgres no publica puerto). Devuelve las
 * filas como arreglos de columnas.
 */
export async function sql(statement) {
  const { stdout } = await compose(
    [
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      ENV.POSTGRES_USER ?? "sellpoint",
      "-d",
      ENV.POSTGRES_DB ?? "sellpoint_loadtest",
      "-v",
      "ON_ERROR_STOP=1",
      "-q",
      "-A",
      "-t",
      "-F",
      "\t",
    ],
    { input: `${statement}\n` },
  );
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\t"));
}

/** Los contenedores del proyecto, por servicio: `{ api: "sellpoint-loadtest-api-1", … }`. */
export async function containers() {
  const { stdout } = await run("docker", [
    "ps",
    "-a",
    "--filter",
    `label=com.docker.compose.project=${PROJECT}`,
    "--format",
    '{{.Label "com.docker.compose.service"}}\t{{.Names}}',
  ]);
  const byService = {};
  for (const line of stdout.split("\n").filter(Boolean)) {
    const [service, name] = line.split("\t");
    if (service !== "migrate") byService[service] = name;
  }
  return byService;
}

/** Reinicios y OOM de cada contenedor, según Docker. */
export async function restarts() {
  const byService = await containers();
  const result = {};
  for (const [service, name] of Object.entries(byService)) {
    const { stdout } = await run("docker", [
      "inspect",
      "--format",
      "{{.RestartCount}}\t{{.State.OOMKilled}}\t{{.State.Status}}\t{{.State.StartedAt}}",
      name,
    ]);
    const [count, oom, status, startedAt] = stdout.trim().split("\t");
    result[service] = { restarts: Number(count), oomKilled: oom === "true", status, startedAt };
  }
  return result;
}

export const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
