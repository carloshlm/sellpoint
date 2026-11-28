#!/usr/bin/env node
// El cálculo de referencia de CPU: un trabajo fijo, de un solo hilo, parecido
// a lo que hace el API (JSON, ordenar, cadenas, hash), que se corre igual en la
// Mac y en Vultr para estimar cuánto más lento es el procesador del servidor.
// Si en Vultr tarda el doble, las cifras de la Mac se dividen, más o menos,
// entre dos (lo que el API hace en JavaScript escala así; Postgres y el disco,
// no exactamente).
//
// Se corre DENTRO de un contenedor con la imagen del API, para medir la misma
// versión de Node y el procesador de la máquina virtual (en la Mac, el del
// perfil `loadtest` de Colima):
//
//   docker run --rm --cpus 1 --entrypoint node \
//     -v "$PWD/infrastructure/load-test:/bench:ro" sellpoint-api:loadtest /bench/cpu-bench.mjs
//
// Imprime una línea JSON con el tiempo de cada parte (mediana de ROUNDS
// vueltas, 5 por omisión) y el total. Menos es mejor.

import { createHash } from "node:crypto";

const ROUNDS = Number(process.env.ROUNDS ?? 5);

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const parts = {
  /** Ordenar 300 mil números. */
  sort() {
    const rand = seeded(1);
    const values = Array.from({ length: 300_000 }, () => rand());
    values.sort((a, b) => a - b);
    return values[0];
  },
  /** Serializar y leer 40 veces un objeto como el de una lista de ventas. */
  json() {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      folio: `VTA-${String(i).padStart(6, "0")}`,
      total: (i * 13.37).toFixed(2),
      items: [{ name: "Arroz clásico 1 kg", quantity: "2", price: "34.50" }],
      createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    }));
    let size = 0;
    for (let i = 0; i < 40; i += 1) size += JSON.parse(JSON.stringify(rows)).length;
    return size;
  },
  /** Una criba de primos hasta 20 millones (puro JavaScript). */
  sieve() {
    const limit = 20_000_000;
    const composite = new Uint8Array(limit + 1);
    let count = 0;
    for (let i = 2; i <= limit; i += 1) {
      if (composite[i]) continue;
      count += 1;
      for (let j = i * i; j <= limit; j += i) composite[j] = 1;
    }
    return count;
  },
  /** Cadenas: armar y recorrer con expresiones regulares, como al validar y formatear. */
  strings() {
    let matches = 0;
    for (let i = 0; i < 200_000; i += 1) {
      const text = `Producto ${i} · código 75099${String(i).padStart(7, "0")} · $${(i % 997) / 10}`;
      if (/\d{12}/.test(text)) matches += text.toUpperCase().length % 7;
    }
    return matches;
  },
  /** SHA-256 de 64 MB (nativo, como los tokens y el hash de las llaves). */
  sha256() {
    const block = Buffer.alloc(1024 * 1024, 7);
    const hash = createHash("sha256");
    for (let i = 0; i < 64; i += 1) hash.update(block);
    return hash.digest("hex").length;
  },
};

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const result = { node: process.version, arch: process.arch, rounds: ROUNDS, ms: {} };
for (const [name, work] of Object.entries(parts)) {
  work();
  const times = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const started = performance.now();
    work();
    times.push(performance.now() - started);
  }
  result.ms[name] = Math.round(median(times));
}
result.ms.total = Object.values(result.ms).reduce((sum, value) => sum + value, 0);
console.log(JSON.stringify(result));
