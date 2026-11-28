#!/usr/bin/env node
// La siembra de la prueba de carga: N negocios ficticios en su prueba gratis
// (plan Plus, el que trae todo negocio nuevo durante 14 días), cada uno con su
// sucursal, un catálogo de entre 300 y 500 productos con código de barras y
// precio, existencias para miles de ventas, uno o dos cajeros y el turno de
// caja abierto de cada quien que vende (la dueña también vende).
//
// Todo entra por el API, por los mismos caminos que la app: el registro, el
// asistente de alta, la importación del catálogo, una entrada de inventario
// confirmada, la invitación del cajero y la apertura del turno. Lo único que
// no pasa por el API es el buzón: el API manda los enlaces de verificación y
// de invitación por correo (y en esta prueba ningún correo sale) y guarda solo
// el hash del token, así que la siembra cambia ese hash por el de un token que
// conoce y lo canjea por el API, que aplica sus reglas de siempre.
//
// Los datos son inventados: correos de example.com y códigos de barras EAN-13
// válidos de una serie ficticia (75099…). Nunca datos de clientes.
//
// Cada petición de un negocio sale con su propio X-Forwarded-For: en la vida
// real cada negocio llega desde su IP y el throttling (300 por minuto y por IP)
// se cuenta por separado.
//
// Variables (todas opcionales):
//   SEED_TENANTS           negocios                          (50)
//   SEED_PRODUCTS_MIN/MAX  productos por negocio             (300 / 500)
//   SEED_CASHIERS_MAX      cajeros por negocio: alterna 1…N  (2)
//   SEED_STOCK             existencias por producto          (5000)
//   SEED_HISTORY_SALES     ventas previas por negocio        (0)
//   SEED_CONCURRENCY       negocios que se siembran a la vez (3)
//   SEED_PASSWORD          contraseña de todos los usuarios  (Carga-Prueba-2026)
//   DATA_FILE              lo que lee k6                     (<trabajo>/tenants.json)
//   API_URL                el API                            (http://127.0.0.1:<API_PORT>)
//
// Si se interrumpe, se vuelve a correr: los negocios que ya están en DATA_FILE
// se saltan.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL, sql, WORK_DIR } from "./lib.mjs";

const TENANTS = Number(process.env.SEED_TENANTS ?? 50);
const PRODUCTS_MIN = Number(process.env.SEED_PRODUCTS_MIN ?? 300);
const PRODUCTS_MAX = Number(process.env.SEED_PRODUCTS_MAX ?? 500);
const CASHIERS_MAX = Number(process.env.SEED_CASHIERS_MAX ?? 2);
const STOCK = Number(process.env.SEED_STOCK ?? 5000);
const HISTORY_SALES = Number(process.env.SEED_HISTORY_SALES ?? 0);
const CONCURRENCY = Number(process.env.SEED_CONCURRENCY ?? 3);
const PASSWORD = process.env.SEED_PASSWORD ?? "Carga-Prueba-2026";
const DATA_FILE = process.env.DATA_FILE ?? join(WORK_DIR, "tenants.json");
/** El nombre con que nacen los negocios de la prueba; la verificación los cuenta por él. */
const NAME_PREFIX = "Negocio de carga";
/** Lo más que acepta `PUT /inventory/documents/:id/lines` de una vez. */
const LINES_PER_DOCUMENT = 500;

// ── Utilidades ──────────────────────────────────────────────────────────────

/** Números pseudoaleatorios con semilla (mulberry32): la misma siembra cada vez. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (value, width) => String(value).padStart(width, "0");

/** EAN-13 con su dígito verificador, a partir de 12 dígitos. */
function ean13(base) {
  const sum = [...base].reduce((acc, digit, i) => acc + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
  return `${base}${(10 - (sum % 10)) % 10}`;
}

/** Una lista del API: un arreglo, o una página con `items` o `rows`. */
function items(value) {
  if (Array.isArray(value)) return value;
  return value.items ?? value.rows ?? [];
}

function idOf(value) {
  const id = value.id ?? value.document?.id ?? value.session?.id;
  if (!id) throw new Error(`La respuesta no trae id: ${JSON.stringify(value).slice(0, 300)}`);
  return id;
}

async function http(method, path, { body, token, ip, headers = {}, okStatuses = [] } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": "es",
        ...(ip && { "X-Forwarded-For": ip }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (response.ok || okStatuses.includes(response.status)) {
      return { status: response.status, body: text ? JSON.parse(text) : {} };
    }
    // Un 503 o un 429 en la siembra es el API ocupado: se espera y se reintenta.
    if ((response.status === 503 || response.status === 429) && attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      continue;
    }
    throw new Error(`${method} ${path} respondió ${response.status}: ${text.slice(0, 600)}`);
  }
}

const api = async (method, path, options) => (await http(method, path, options)).body;

async function login(email, ip) {
  const { accessToken } = await api("POST", "/auth/login", {
    body: { email, password: PASSWORD },
    ip,
  });
  return accessToken;
}

/**
 * El buzón. Cambia el hash del token vigente de `email` en `table`
 * (`email_verification_tokens` o `password_reset_tokens`) por el de uno nuevo
 * y devuelve ese token, listo para canjearse por el API.
 */
async function plantToken(table, email) {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const rows = await sql(
      `UPDATE ${table} SET token_hash = '${hash}' WHERE id = (
         SELECT t.id FROM ${table} t JOIN users u ON u.id = t.user_id
         WHERE lower(u.email) = lower('${email}') AND t.used_at IS NULL
         ORDER BY t.created_at DESC LIMIT 1)
       RETURNING id;`,
    );
    if (rows.length === 1) return token;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No apareció el token de ${table} para ${email}.`);
}

// ── El catálogo ─────────────────────────────────────────────────────────────

const NOUNS = [
  "Arroz",
  "Frijol negro",
  "Aceite vegetal",
  "Azúcar estándar",
  "Café molido",
  "Galletas de avena",
  "Jabón de tocador",
  "Detergente en polvo",
  "Leche entera",
  "Atún en agua",
  "Sopa de pasta",
  "Salsa picante",
  "Refresco de cola",
  "Agua natural",
  "Jugo de naranja",
  "Cereal de maíz",
  "Papel higiénico",
  "Shampoo",
  "Pasta dental",
  "Harina de trigo",
  "Chiles en vinagre",
  "Mayonesa",
  "Puré de tomate",
  "Avena",
  "Chocolate en polvo",
  "Pan de caja",
  "Tortillas de harina",
  "Servilletas",
  "Cloro",
  "Suavizante",
];
const VARIANTS = [
  "clásico",
  "integral",
  "light",
  "natural",
  "extra",
  "familiar",
  "premium",
  "económico",
];
const SIZES = ["250 g", "500 g", "1 kg", "355 ml", "600 ml", "1 L", "2 L", "12 piezas"];

/**
 * El catálogo de un negocio. Los nombres no se repiten dentro del negocio: la
 * lista de productos pagina ordenando solo por nombre, y con nombres repetidos
 * una página puede saltarse un producto (ver el README, «Hallazgos»).
 */
function catalogFor(index) {
  const rand = random(20261128 + index);
  const count = PRODUCTS_MIN + Math.floor(rand() * (PRODUCTS_MAX - PRODUCTS_MIN + 1));
  const names = NOUNS.flatMap((noun) =>
    VARIANTS.flatMap((variant) => SIZES.map((size) => `${noun} ${variant} ${size}`)),
  );
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  if (count > names.length) throw new Error(`Solo hay ${names.length} nombres distintos.`);
  const products = [];
  for (let p = 1; p <= count; p += 1) {
    const price = Math.round((8 + rand() * 292) * 2) / 2;
    const cost = Math.round(price * (0.6 + rand() * 0.2) * 100) / 100;
    products.push({
      barcode: ean13(`75099${pad(index + 1, 3)}${pad(p, 4)}`),
      sku: `C${pad(index + 1, 3)}-${pad(p, 4)}`,
      name: names[p - 1],
      price,
      cost,
    });
  }
  return products;
}

function csvOf(products) {
  const header = "codigo_de_barras,sku,nombre,costo,precio,stock_minimo";
  const rows = products.map((p) =>
    [p.barcode, p.sku, p.name, p.cost.toFixed(2), p.price.toFixed(2), "5"].join(","),
  );
  return [header, ...rows].join("\n");
}

// ── Un negocio ──────────────────────────────────────────────────────────────

function identityOf(index) {
  const n = pad(index + 1, 3);
  const cashiers = 1 + (index % Math.max(1, CASHIERS_MAX));
  return {
    index,
    name: `${NAME_PREFIX} ${n}`,
    // 10.77.x.y: una IP privada y distinta por negocio, para el X-Forwarded-For.
    ip: `10.77.${Math.floor(index / 250)}.${(index % 250) + 1}`,
    owner: { email: `carga-${n}-duena@example.com`, firstName: "Dueña", lastName: `Carga ${n}` },
    cashiers: Array.from({ length: cashiers }, (_, c) => ({
      email: `carga-${n}-cajero-${c + 1}@example.com`,
      firstName: "Cajero",
      lastName: `Carga ${n}-${c + 1}`,
    })),
  };
}

async function openShift(token, ip, warehouseId) {
  await http("POST", "/pos/session", {
    body: { warehouseId, openingCash: 500 },
    token,
    ip,
    okStatuses: [409],
  });
}

async function seedTenant(index) {
  const who = identityOf(index);
  const { ip } = who;
  const started = Date.now();

  // 1. El registro y la verificación del correo, como en la pantalla de alta.
  await api("POST", "/auth/register-tenant", {
    body: {
      tenantName: who.name,
      email: who.owner.email,
      password: PASSWORD,
      firstName: who.owner.firstName,
      lastName: who.owner.lastName,
      locale: "es",
      acceptTerms: true,
      acceptPrivacy: true,
    },
    ip,
  });
  const verification = await plantToken("email_verification_tokens", who.owner.email);
  await api("POST", "/auth/verify-email", { body: { token: verification }, ip });
  const owner = await login(who.owner.email, ip);

  // 2. El asistente de alta. Terminarlo siembra los impuestos del país.
  const day = pad((index % 28) + 1, 2);
  await api("PATCH", "/tenants/me", {
    token: owner,
    ip,
    body: {
      name: who.name,
      legalName: `${who.owner.firstName} ${who.owner.lastName}`,
      country: "MX",
      currency: "MXN",
      timezone: "America/Mexico_City",
      // RFC de persona física con el formato válido; inventado.
      taxId: `MERR8507${day}LK4`,
      address: `Calle de la Prueba ${index + 1}`,
      addressLine2: "Col. Centro",
      city: "Ciudad de México",
      region: "CMX",
      postalCode: "06000",
      phone: `+5255550${pad(index + 1, 5)}`,
    },
  });
  await api("POST", "/tenants/me/complete-onboarding", { token: owner, ip });

  // 3. El catálogo, por la importación (un archivo, como lo sube un cliente).
  const catalog = catalogFor(index);
  const report = await api("POST", "/products/import", {
    token: owner,
    ip,
    body: { content: csvOf(catalog) },
  });
  if (report.imported !== catalog.length) {
    throw new Error(
      `${who.name}: se importaron ${report.imported} de ${catalog.length} productos: ${JSON.stringify(report).slice(0, 600)}`,
    );
  }
  const idBySku = new Map();
  for (let page = 1; ; page += 1) {
    const list = items(
      await api("GET", `/products?page=${page}&pageSize=100`, { token: owner, ip }),
    );
    for (const product of list) idBySku.set(product.sku, product.id);
    if (list.length < 100) break;
  }
  const products = catalog.map((p) => {
    const id = idBySku.get(p.sku);
    if (!id) throw new Error(`${who.name}: no encontré el producto ${p.sku} en la lista.`);
    return { ...p, id };
  });

  // 4. La sucursal y la mercancía: una entrada confirmada por cada 500 productos.
  const [warehouse] = items(await api("GET", "/warehouses", { token: owner, ip }));
  if (!warehouse) throw new Error(`${who.name} nació sin sucursal.`);
  const warehouseId = warehouse.id;
  for (let from = 0; from < products.length; from += LINES_PER_DOCUMENT) {
    const chunk = products.slice(from, from + LINES_PER_DOCUMENT);
    const entry = idOf(
      await api("POST", "/inventory/documents", {
        token: owner,
        ip,
        body: { type: "entry", warehouseId },
      }),
    );
    await api("PATCH", `/inventory/documents/${entry}`, {
      token: owner,
      ip,
      body: {
        reasonCode: "invoice",
        reference: `F-CARGA-${index + 1}-${from / LINES_PER_DOCUMENT + 1}`,
      },
    });
    await api("PUT", `/inventory/documents/${entry}/lines`, {
      token: owner,
      ip,
      body: {
        lines: chunk.map((p) => ({ productId: p.id, quantity: STOCK, unitCost: p.cost })),
      },
    });
    await api("POST", `/inventory/documents/${entry}/confirm`, { token: owner, ip, body: {} });
  }

  // 5. El equipo: cada cajero entra por su invitación, acepta los términos y
  //    abre su turno. La dueña abre el suyo.
  const roles = items(await api("GET", "/roles", { token: owner, ip }));
  const seller = roles.find((role) => role.systemKey === "seller");
  if (!seller) throw new Error(`${who.name}: no tiene el rol de fábrica «seller».`);
  const users = [{ email: who.owner.email, kind: "owner" }];
  const tokens = [owner];
  for (const cashier of who.cashiers) {
    await api("POST", "/users", {
      token: owner,
      ip,
      body: { ...cashier, locale: "es", roleIds: [seller.id], defaultWarehouseId: warehouseId },
    });
    const invitation = await plantToken("password_reset_tokens", cashier.email);
    await api("POST", "/auth/reset-password", {
      body: { token: invitation, password: PASSWORD },
      ip,
    });
    const token = await login(cashier.email, ip);
    await api("POST", "/auth/accept-terms", { token, ip });
    await openShift(token, ip, warehouseId);
    users.push({ email: cashier.email, kind: "cashier" });
    tokens.push(token);
  }
  await openShift(owner, ip, warehouseId);

  // 6. Opcional: ventas de antes, para que el historial y el panel no arranquen vacíos.
  const rand = random(7 + index);
  for (let s = 0; s < HISTORY_SALES; s += 1) {
    const product = products[Math.floor(rand() * products.length)];
    await api("POST", "/pos/sales", {
      token: tokens[s % tokens.length],
      ip,
      headers: { "Idempotency-Key": randomUUID() },
      body: {
        paymentMethod: rand() < 0.6 ? "cash" : "card",
        lines: [{ productId: product.id, quantity: 1 + Math.floor(rand() * 3) }],
      },
    });
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `  · ${who.name}: ${products.length} productos, ${who.cashiers.length} cajero(s), ` +
      `${users.length} turnos abiertos${HISTORY_SALES ? `, ${HISTORY_SALES} ventas previas` : ""} (${seconds} s)`,
  );
  return {
    index,
    name: who.name,
    ip,
    warehouseId,
    users,
    barcodes: products.map((p) => p.barcode),
  };
}

// ── La siembra ──────────────────────────────────────────────────────────────

function load() {
  if (!existsSync(DATA_FILE)) return { password: PASSWORD, tenants: [] };
  const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
  if (data.password !== PASSWORD) {
    throw new Error(`${DATA_FILE} se sembró con otra contraseña (SEED_PASSWORD).`);
  }
  return data;
}

function save(data) {
  data.tenants.sort((a, b) => a.index - b.index);
  const temporary = `${DATA_FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(data)}\n`);
  renameSync(temporary, DATA_FILE);
}

async function verify() {
  const [[tenants, subscriptions]] = await sql(
    `SELECT count(*), count(*) FILTER (WHERE s.status = 'trialing' AND p.code = 'plus')
       FROM tenants t
       JOIN tenant_subscriptions s ON s.tenant_id = t.id
       JOIN plans p ON p.id = s.plan_id
      WHERE t.name LIKE '${NAME_PREFIX} %';`,
  );
  const [[minProducts, maxProducts, products]] = await sql(
    `SELECT min(c), max(c), sum(c) FROM (
       SELECT t.id, count(p.id) AS c FROM tenants t JOIN products p ON p.tenant_id = t.id
        WHERE t.name LIKE '${NAME_PREFIX} %' GROUP BY t.id) x;`,
  );
  const [[cashiers, owners]] = await sql(
    `SELECT count(*) FILTER (WHERE r.system_key = 'seller'), count(*) FILTER (WHERE r.system_key = 'admin')
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
       JOIN tenants t ON t.id = u.tenant_id
      WHERE t.name LIKE '${NAME_PREFIX} %' AND u.status = 'active';`,
  );
  const [[shifts]] = await sql(
    `SELECT count(*) FROM cashbox_sessions c JOIN tenants t ON t.id = c.tenant_id
      WHERE t.name LIKE '${NAME_PREFIX} %' AND c.status = 'open';`,
  );
  const [[minStock, stocked]] = await sql(
    `SELECT min(s.quantity), count(*) FROM stock_by_warehouse s JOIN tenants t ON t.id = s.tenant_id
      WHERE t.name LIKE '${NAME_PREFIX} %';`,
  );
  console.log("\nVerificación en la base:");
  console.log(`  negocios: ${tenants} (en prueba gratis de Plus: ${subscriptions})`);
  console.log(`  productos: ${products} (de ${minProducts} a ${maxProducts} por negocio)`);
  console.log(`  usuarios activos: ${owners} dueñas y ${cashiers} cajeros`);
  console.log(`  turnos abiertos: ${shifts}`);
  console.log(`  existencias: ${stocked} renglones, el más bajo con ${Number(minStock)}`);
}

async function main() {
  const data = load();
  data.password = PASSWORD;
  data.apiUrl = API_URL;
  const done = new Set(data.tenants.map((t) => t.index));
  const pending = Array.from({ length: TENANTS }, (_, i) => i).filter((i) => !done.has(i));
  console.log(
    `Sembrando ${pending.length} negocio(s) en ${API_URL} (${done.size} ya estaban en ${DATA_FILE})…`,
  );
  const started = Date.now();
  let failed = 0;
  const worker = async () => {
    for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
      try {
        data.tenants.push(await seedTenant(next));
        save(data);
      } catch (error) {
        failed += 1;
        console.error(`  ✗ negocio ${next + 1}: ${error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`Siembra: ${((Date.now() - started) / 60000).toFixed(1)} min, ${failed} con error.`);
  await verify();
  if (failed > 0) process.exitCode = 1;
}

await main();
