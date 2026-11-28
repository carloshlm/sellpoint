// Arma el reporte de la prueba de carga en PDF a partir de un .md y un JSON de datos.
//
// El .md es la fuente única del texto: se lee igual en GitHub y en el PDF. Lleva marcadores en
// comentarios HTML, que en el .md no se ven y en el PDF se cambian por figuras:
//   <!-- tiles -->            las cifras principales (datos.tiles)
//   <!-- chart:<nombre> -->   una gráfica de datos.charts[<nombre>]
//   <!-- pagebreak -->        salto de página
//
// Uso: node report/build-report.mjs <reporte.md> <datos.json> <salida.pdf>
// Deja también <salida>.html junto al PDF, para revisarlo en el navegador.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

// Colores: la paleta categórica validada (orden fijo, nunca se cicla) y las tintas de texto.
// Tres de los cuatro colores quedan bajo 3:1 contra el blanco, así que cada serie lleva su
// nombre visible (leyenda y etiquetas) y el reporte trae las tablas completas.
const INK = "#191919";
const INK_2 = "#666666";
const GRID = "#e7e7e7";
const AXIS = "#c2c2c2";
const SURFACE = "#ffffff";
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600"];
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

// marked no es dependencia de esta carpeta (su package.json no tiene ninguna): se toma la
// copia que ya trae el monorepo en node_modules/.pnpm.
async function loadMarked() {
  const store = join(repoRoot, "node_modules/.pnpm");
  const dir = existsSync(store)
    ? readdirSync(store).find((name) => name.startsWith("marked@"))
    : undefined;
  if (!dir)
    throw new Error("No encontré marked en node_modules/.pnpm: corre pnpm install en la raíz.");
  const entry = join(store, dir, "node_modules/marked/lib/marked.esm.js");
  const { marked } = await import(pathToFileURL(entry).href);
  return marked;
}

function findChrome() {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error("No encontré Chrome: indica su ruta en la variable CHROME.");
  return found;
}

const esc = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Números como se escriben en México: coma de miles y punto decimal.
const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
const fmtMs = (ms) => {
  if (ms >= 10000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
};
const fmtSecTick = (ms) => (ms === 0 ? "0" : `${(ms / 1000).toLocaleString("en-US")} s`);

/** Lee los escalones de una corrida: o vienen en el JSON, o se leen del results.json indicado. */
function loadSteps(ladder, baseDir) {
  if (ladder.steps) return ladder.steps;
  return JSON.parse(readFileSync(resolve(baseDir, ladder.file), "utf8"));
}

/** Valor de una métrica de un escalón, por ruta con puntos («sale.p95», «monitor.api.cpuAvg»). */
const pick = (step, path) =>
  path.split(".").reduce((value, key) => (value == null ? value : value[key]), step);

function niceMax(value, step) {
  return Math.max(step, Math.ceil(value / step) * step);
}

/** Leyenda en un renglón: la muestra (línea con punto, o cuadro para barras) va junto al nombre. */
function legend(items, x, y, swatch = "line") {
  let cursor = x;
  return items
    .map(({ label, color }) => {
      const width = 26 + label.length * 6.6;
      const mark =
        swatch === "box"
          ? `<rect x="${cursor + 2}" y="${y - 6}" width="12" height="12" rx="3" fill="${color}"/>`
          : `<line x1="${cursor}" y1="${y}" x2="${cursor + 16}" y2="${y}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
        <circle cx="${cursor + 8}" cy="${y}" r="4" fill="${color}" stroke="${SURFACE}" stroke-width="2"/>`;
      const item = `${mark}
        <text x="${cursor + 22}" y="${y + 4}" font-size="12" fill="${INK_2}">${esc(label)}</text>`;
      cursor += width + 14;
      return item;
    })
    .join("");
}

/**
 * Gráfica de líneas contra los cajeros a la vez. Los valores arriba del tope del eje se dibujan
 * pegados al tope con un triángulo y su valor real, para que un 15 s no aplaste lo demás.
 */
function lineChart(spec, ladders, baseDir) {
  const W = 680;
  const H = spec.height ?? 235;
  const m = { l: 52, r: 18, t: 40, b: 42 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const series = spec.series.map((s, i) => {
    const ladder = ladders[s.ladder];
    if (!ladder)
      throw new Error(
        `La gráfica ${spec.title} pide la corrida «${s.ladder}», que no está en ladders.`,
      );
    const steps = loadSteps(ladder, baseDir);
    const points = steps
      .map((step) => ({ x: step.vus, y: pick(step, s.metric) }))
      .filter((p) => typeof p.y === "number" && Number.isFinite(p.y))
      .sort((a, b) => a.x - b.x);
    return { ...s, color: SERIES[s.slot ?? i], points };
  });

  const xMax =
    spec.xMax ?? niceMax(Math.max(...series.flatMap((s) => s.points.map((p) => p.x))), 100);
  const yMax = spec.yMax;
  const sx = (x) => m.l + (x / xMax) * pw;
  const sy = (y) => m.t + ph - (Math.min(y, yMax) / yMax) * ph;
  const yFmt = spec.yUnit === "ms" ? fmtSecTick : (v) => `${v} %`;

  const xStep = spec.xStep ?? (xMax > 500 ? 100 : 50);
  const xTicks = [];
  for (let x = 0; x <= xMax; x += xStep) xTicks.push(x);

  const parts = [];
  parts.push(legend(series, m.l, 14));
  for (const tick of spec.yTicks) {
    const y = sy(tick);
    parts.push(
      `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="${tick === 0 ? AXIS : GRID}" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${m.l - 8}" y="${y + 4}" font-size="11" fill="${INK_2}" text-anchor="end" style="font-variant-numeric: tabular-nums">${yFmt(tick)}</text>`,
    );
  }
  for (const tick of xTicks) {
    parts.push(
      `<text x="${sx(tick)}" y="${m.t + ph + 18}" font-size="11" fill="${INK_2}" text-anchor="middle" style="font-variant-numeric: tabular-nums">${fmtInt(tick)}</text>`,
    );
  }
  parts.push(
    `<text x="${m.l + pw / 2}" y="${H - 6}" font-size="11" fill="${INK_2}" text-anchor="middle">${esc(spec.xLabel ?? "Cajeros cobrando a la vez")}</text>`,
  );

  if (spec.reference) {
    const y = sy(spec.reference.y);
    parts.push(
      `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="${INK_2}" stroke-width="1"/>`,
    );
    // labelX (en cajeros) mueve la etiqueta adonde no la cruce ninguna línea; el halo blanco la
    // separa de la cuadrícula.
    const labelX = spec.reference.labelX == null ? m.l + 6 : sx(spec.reference.labelX);
    parts.push(
      `<text x="${labelX}" y="${y - 6}" font-size="11" fill="${INK}" stroke="${SURFACE}" stroke-width="3" paint-order="stroke">${esc(spec.reference.label)}</text>`,
    );
  }

  for (const s of series) {
    const d = s.points
      .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`)
      .join(" ");
    parts.push(
      `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
  }
  // Marcadores y etiquetas encima de todas las líneas, para que ninguna los tape.
  for (const s of series) {
    for (const p of s.points) {
      const x = sx(p.x);
      if (p.y > yMax) {
        const y = m.t;
        parts.push(
          `<path d="M${x - 5},${y + 6} L${x + 5},${y + 6} L${x},${y - 3} Z" fill="${s.color}" stroke="${SURFACE}" stroke-width="1.5"/>`,
        );
        if (s.labelOverflow !== false) {
          // Cerca del borde derecho, el valor va a la izquierda del triángulo para no cortarse.
          const nearEdge = x > W - m.r - 50;
          parts.push(
            `<text x="${nearEdge ? x - 9 : x + 8}" y="${y + 8}" font-size="11" fill="${INK}" text-anchor="${nearEdge ? "end" : "start"}">${fmtMs(p.y)}</text>`,
          );
        }
      } else {
        parts.push(
          `<circle cx="${x}" cy="${sy(p.y)}" r="4" fill="${s.color}" stroke="${SURFACE}" stroke-width="2"/>`,
        );
      }
    }
    if (s.ceiling) {
      const p = s.points.find((point) => point.x === s.ceiling);
      if (p) {
        const [dx, dy] = s.ceilingOffset ?? [-8, -10];
        parts.push(
          `<text x="${sx(p.x) + dx}" y="${sy(p.y) + dy}" font-size="11.5" font-weight="600" fill="${INK}" stroke="${SURFACE}" stroke-width="3" paint-order="stroke" text-anchor="${dx < 0 ? "end" : "start"}">${esc(s.ceilingLabel ?? `techo: ${fmtInt(p.x)}`)}</text>`,
        );
      }
    }
  }

  return figure(spec, W, H, parts.join("\n"));
}

/** Barras horizontales apiladas (por ejemplo, API + Postgres por petición), con el total en la punta. */
function stackedBars(spec) {
  const W = 680;
  const rowH = 30;
  const bar = 18;
  const m = { l: 170, r: 70, t: 40, b: 12 };
  const H = m.t + spec.rows.length * rowH + m.b;
  const pw = W - m.l - m.r;
  const max = Math.max(...spec.rows.map((r) => r.values.reduce((a, b) => a + b, 0)));
  const scale = pw / max;
  const series = spec.series.map((s, i) => ({ ...s, color: SERIES[s.slot ?? i] }));

  const parts = [legend(series, m.l, 14, "box")];
  parts.push(
    `<line x1="${m.l}" y1="${m.t - 6}" x2="${m.l}" y2="${H - m.b}" stroke="${AXIS}" stroke-width="1"/>`,
  );
  spec.rows.forEach((row, r) => {
    const y = m.t + r * rowH + (rowH - bar) / 2;
    let x = m.l;
    const segments = row.values
      .map((value, i) => ({ value, color: series[i].color }))
      .filter((s) => s.value > 0);
    segments.forEach((segment, i) => {
      const width = segment.value * scale;
      const last = i === segments.length - 1;
      // 2 px de superficie entre segmentos; la punta de datos va redondeada y la base cuadrada.
      const w = Math.max(0, last ? width : width - 2);
      if (last) {
        const rr = Math.min(4, w);
        parts.push(
          `<path d="M${x},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + bar - rr} Q${x + w},${y + bar} ${x + w - rr},${y + bar} H${x} Z" fill="${segment.color}"/>`,
        );
      } else {
        parts.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${bar}" fill="${segment.color}"/>`,
        );
      }
      x += width;
    });
    const total = row.values.reduce((a, b) => a + b, 0);
    parts.push(
      `<text x="${m.l - 10}" y="${y + bar / 2 + 4}" font-size="12" fill="${INK}" text-anchor="end"${row.strong ? ' font-weight="600"' : ""}>${esc(row.name)}</text>`,
    );
    parts.push(
      `<text x="${x + 6}" y="${y + bar / 2 + 4}" font-size="11.5" fill="${INK}" style="font-variant-numeric: tabular-nums"${row.strong ? ' font-weight="600"' : ""}>${total.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${esc(spec.unit)}</text>`,
    );
  });
  return figure(spec, W, H, parts.join("\n"));
}

function figure(spec, W, H, body) {
  const caption = spec.caption ? `<figcaption>${esc(spec.caption)}</figcaption>` : "";
  return `<figure class="chart">
  <div class="chart-title">${esc(spec.title)}</div>
  ${spec.subtitle ? `<div class="chart-subtitle">${esc(spec.subtitle)}</div>` : ""}
  <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(spec.title)}" font-family='${FONT}'>${body}</svg>
  ${caption}
</figure>`;
}

function tiles(list) {
  const items = list
    .map(
      (t, i) => `<div class="tile${i === 0 ? " hero" : ""}">
    <div class="tile-label">${esc(t.label)}</div>
    <div class="tile-value">${esc(t.value)}</div>
    ${t.note ? `<div class="tile-note">${esc(t.note)}</div>` : ""}
  </div>`,
    )
    .join("\n");
  return `<div class="tiles">${items}</div>`;
}

const CSS = `
@page { size: Letter; margin: 15mm 16mm 16mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: ${FONT}; color: ${INK}; font-size: 10pt; line-height: 1.4; margin: 0; }
h1 { font-size: 21pt; line-height: 1.15; margin: 0 0 4pt; }
h1 + p { color: ${INK_2}; margin-top: 0; }
h2 { font-size: 14.5pt; margin: 14pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid ${GRID}; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 12pt 0 4pt; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
ul, ol { padding-left: 18pt; }
code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 9pt; background: #f3f4f6; padding: 0 3px; border-radius: 3px; }
blockquote { margin: 10pt 0; padding: 8pt 12pt; background: #f4f8fe; border-left: 3px solid ${SERIES[0]}; border-radius: 4px; }
blockquote p { margin: 4pt 0; }
table { border-collapse: collapse; width: 100%; font-size: 8.6pt; margin: 6pt 0 10pt; break-inside: auto; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th { background: #f3f4f6; text-align: left; font-weight: 600; }
th, td { padding: 3pt 5pt; border-bottom: 1px solid ${GRID}; vertical-align: top; }
td { font-variant-numeric: tabular-nums; }
.chart { margin: 10pt 0 14pt; break-inside: avoid; }
.chart-title { font-weight: 600; font-size: 11.5pt; }
.chart-subtitle { color: ${INK_2}; font-size: 9.5pt; margin-bottom: 2pt; }
figcaption { color: ${INK_2}; font-size: 9pt; margin-top: 2pt; }
.tiles { display: grid; grid-template-columns: 1.3fr 1fr 1fr 1fr; gap: 8pt; margin: 12pt 0 6pt; break-inside: avoid; }
.tile { border: 1px solid ${GRID}; border-radius: 8px; padding: 8pt 10pt; }
.tile-label { color: ${INK_2}; font-size: 8.8pt; }
.tile-value { font-size: 17pt; font-weight: 600; line-height: 1.2; margin-top: 2pt; }
.tile.hero .tile-value { font-size: 30pt; }
.tile-note { color: ${INK_2}; font-size: 8.5pt; margin-top: 2pt; }
/* break-before en un div vacío: si ya cae al inicio de una página, no agrega otra en blanco. */
.pagebreak { break-before: page; }
pre { background: #f3f4f6; padding: 8pt 10pt; border-radius: 4px; }
pre code { background: none; padding: 0; }
`;

async function main() {
  const [mdPath, dataPath, pdfPath] = process.argv.slice(2);
  if (!mdPath || !dataPath || !pdfPath) {
    console.error("Uso: node report/build-report.mjs <reporte.md> <datos.json> <salida.pdf>");
    process.exit(2);
  }
  const data = JSON.parse(readFileSync(dataPath, "utf8"));
  const baseDir = dirname(resolve(dataPath));
  const marked = await loadMarked();

  let md = readFileSync(mdPath, "utf8");
  // Los marcadores se cambian ANTES de pasar por marked, como bloques HTML sueltos.
  md = md.replace(/<!--\s*tiles\s*-->/g, () => `\n${tiles(data.tiles ?? [])}\n`);
  md = md.replace(/<!--\s*pagebreak\s*-->/g, '\n<div class="pagebreak"></div>\n');
  md = md.replace(/<!--\s*chart:([\w-]+)\s*-->/g, (_, name) => {
    const spec = data.charts?.[name];
    if (!spec) throw new Error(`El .md pide la gráfica «${name}», que no está en datos.charts.`);
    const svg =
      spec.type === "bars" ? stackedBars(spec) : lineChart(spec, data.ladders ?? {}, baseDir);
    // marked deja pasar un bloque HTML solo si no tiene renglones en blanco.
    return `\n${svg.replace(/\n\s*\n/g, "\n")}\n`;
  });

  const title = (md.match(/^#\s+(.+)$/m) ?? [])[1] ?? "Reporte";
  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body>${marked.parse(md)}</body></html>`;

  const htmlPath = `${pdfPath.replace(/\.pdf$/i, "")}.html`;
  writeFileSync(htmlPath, html);
  execFileSync(
    findChrome(),
    [
      "--headless",
      "--disable-gpu",
      "--no-pdf-header-footer",
      `--print-to-pdf=${resolve(pdfPath)}`,
      pathToFileURL(resolve(htmlPath)).href,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  console.log(`PDF: ${resolve(pdfPath)}\nHTML: ${resolve(htmlPath)}`);
}

await main();
