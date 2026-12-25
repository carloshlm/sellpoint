import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { Browser } from "./support/browser";
import * as people from "./support/people";
import { startTestApp } from "./support/start-test-app";

interface Row {
  sku: string;
  lot: { id: string; lotCode: string };
  warehouse: { id: string; name: string };
  location: string;
  quantity: string;
  expired: boolean;
  draft: { id: string; folio: string } | null;
}

interface Exit {
  id: string;
  folio: string;
}

/**
 * Dar salida a varios lotes caducados de una vez (Carlos, 2026-12-25): «¿no
 * sería mejor que hubiera opción de seleccionar a cuáles se les quiere dar
 * salida por caducados?».
 *
 * El producto es el de su captura: el lote CAD12 en dos ubicaciones de una
 * sucursal y una pieza en la otra.
 */
describe("Salidas por caducado de varios lotes (F10-EXPIRED)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mailer: NoopMailer;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    mailer = app.get<NoopMailer>(MAILER);
  });

  afterAll(async () => {
    await app.close();
  });

  async function scenario() {
    const person = await people.registerOwner(app, mailer);
    const owner = new Browser(app);
    await owner.signIn(person);
    const { tenantId, userId } = person;
    const data = await prisma.withTenantContext(tenantId, async (tx) => {
      const { id: centralId } = await tx.warehouse.findFirstOrThrow({ select: { id: true } });
      const central = await tx.warehouse.update({
        where: { id: centralId },
        data: { name: "Almacén Central" },
      });
      const north = await tx.warehouse.create({
        data: { tenantId, code: `N-${randomUUID().slice(0, 8)}`, name: "Almacén Norte" },
      });
      const createProduct = async (
        sku: string,
        lotCode: string,
        expiresAt: string,
        buckets: { warehouseId: string; location: string; quantity: number }[],
      ) => {
        const product = await tx.product.create({
          data: { tenantId, sku, name: sku, tracksLots: true },
        });
        const presentation = await tx.productPresentation.create({
          data: {
            tenantId,
            productId: product.id,
            name: "Pieza",
            factor: 1,
            allowFractionalInput: false,
          },
        });
        const lot = await tx.productLot.create({
          data: { tenantId, productId: product.id, lotCode, expiresAt: new Date(expiresAt) },
        });
        await tx.stockLot.createMany({
          data: buckets.map((bucket) => ({ tenantId, lotId: lot.id, ...bucket })),
        });
        const totals = new Map<string, number>();
        for (const { warehouseId, quantity } of buckets) {
          totals.set(warehouseId, (totals.get(warehouseId) ?? 0) + quantity);
        }
        await tx.stockByWarehouse.createMany({
          data: [...totals].map(([warehouseId, quantity]) => ({
            tenantId,
            productId: product.id,
            warehouseId,
            quantity,
          })),
        });
        return { productId: product.id, presentationId: presentation.id, lotId: lot.id };
      };
      return {
        centralId: central.id,
        northId: north.id,
        advil: await createProduct("ADVIL", "CAD12", "2026-08-01", [
          { warehouseId: central.id, location: "", quantity: 5 },
          { warehouseId: central.id, location: "A-03-45", quantity: 299 },
          { warehouseId: north.id, location: "", quantity: 1 },
        ]),
        onion: await createProduct("ONION", "ST01", "2026-08-31", [
          { warehouseId: central.id, location: "B-01-01", quantity: 300 },
        ]),
        fresh: await createProduct("FRESH", "ST90", "2037-05-28", [
          { warehouseId: central.id, location: "", quantity: 40 },
        ]),
      };
    });

    const rows = async (query = "?days=0&onlyExpired=true") => {
      const response = await owner.send("get", `/inventory/expiring${query}`);
      expect(response.status).toBe(200);
      return response.body as Row[];
    };
    /** Da salida a esos renglones, todos en la sucursal del primero. */
    const discard = (chosen: Row[], browser = owner) =>
      browser.send("post", "/inventory/expiring/exits", {
        warehouseId: chosen[0]?.warehouse.id,
        lots: chosen.map((row) => ({ lotId: row.lot.id, location: row.location })),
      });
    const drafts = () =>
      prisma.withTenantContext(tenantId, (tx) =>
        tx.inventoryDocument.count({ where: { type: "exit", status: "draft" } }),
      );
    const stock = () =>
      prisma.withTenantContext(tenantId, async (tx) => {
        const { _sum } = await tx.stockLot.aggregate({
          where: { lot: { expiresAt: { lt: new Date("2027-01-01") } } },
          _sum: { quantity: true },
        });
        return Number(_sum.quantity ?? 0);
      });
    /** La misma cuenta, con otros permisos. */
    const withPermissions = (permissions: string[]) => {
      const browser = new Browser(app);
      browser.accessToken = app
        .get(TokenService)
        .signAccessToken({ sub: userId, tenantId, permissions, locale: "es" });
      return browser;
    };
    return {
      ...data,
      tenantId,
      userId,
      owner,
      rows,
      discard,
      drafts,
      stock,
      withPermissions,
    };
  }

  it("todo lo vencido de una sucursal sale en un solo borrador, y al confirmarlo queda en cero", async () => {
    const { owner, rows, discard, stock, centralId, advil, onion } = await scenario();
    const expired = await rows();
    // El mismo lote en tres lugares, siempre en el mismo orden.
    expect(expired.map((row) => [row.sku, row.warehouse.name, row.location])).toEqual([
      ["ADVIL", "Almacén Central", ""],
      ["ADVIL", "Almacén Central", "A-03-45"],
      ["ADVIL", "Almacén Norte", ""],
      ["ONION", "Almacén Central", "B-01-01"],
    ]);
    expect(expired.every((row) => row.draft === null)).toBe(true);

    const response = await discard(expired.filter((row) => row.warehouse.id === centralId));

    expect(response.status).toBe(201);
    const exit = response.body as Exit;
    expect(exit).toEqual({ id: expect.any(String), folio: expect.stringMatching(/^SAL-/) });
    // Es un borrador: hasta confirmarlo no se mueve nada.
    expect(await stock()).toBe(605);

    const detail = (await owner.send("get", `/inventory/documents/${exit.id}`)).body as {
      status: string;
      reasonCode: string;
      reasonNote: string;
      rows: {
        productId: string;
        presentationId: string;
        lotCode: string;
        location: string | null;
        quantityInput: string;
        errors: unknown[];
      }[];
    };
    expect(detail).toMatchObject({
      status: "draft",
      reasonCode: "expired",
      warehouse: { id: centralId },
    });
    expect(detail.reasonNote).toMatch(/^Lotes caducados al \d{2}\/\d{2}\/\d{4}$/);
    // Lo que no tiene ubicación va después: su línea toma de cualquiera, y si
    // fuera antes le quitaría sus piezas a la que sí la dice.
    expect(
      detail.rows.map((row) => [row.productId, row.lotCode, row.location, row.quantityInput]),
    ).toEqual([
      [advil.productId, "CAD12", "A-03-45", "299"],
      [advil.productId, "CAD12", null, "5"],
      [onion.productId, "ST01", "B-01-01", "300"],
    ]);
    expect(detail.rows.map((row) => row.presentationId)).toEqual([
      advil.presentationId,
      advil.presentationId,
      onion.presentationId,
    ]);
    expect(detail.rows.flatMap((row) => row.errors)).toEqual([]);

    const confirmed = await owner.send("post", `/inventory/documents/${exit.id}/confirm`);
    expect(confirmed.status).toBe(201);
    // Lo de la otra sucursal ni se toca: tiene su propia salida.
    expect(await stock()).toBe(1);
    expect((await rows()).map((row) => row.warehouse.name)).toEqual(["Almacén Norte"]);
  });

  it("cada salida es de una sola sucursal: un lote de otra no entra", async () => {
    const { owner, rows, drafts, northId } = await scenario();
    const all = await rows();
    const onion = all.find((row) => row.sku === "ONION") as Row;
    const send = (body: object) => owner.send("post", "/inventory/expiring/exits", body);

    // ONION solo está en la Central.
    const lots = [{ lotId: onion.lot.id, location: onion.location }];
    expect((await send({ warehouseId: northId, lots })).status).toBe(409);
    // Y la sucursal es una para toda la salida: no se puede decir por renglón.
    const mixed = all.map((row) => ({
      lotId: row.lot.id,
      warehouseId: row.warehouse.id,
      location: row.location,
    }));
    expect((await send({ lots: mixed })).status).toBe(400);
    expect((await send({ warehouseId: northId, lots: mixed })).status).toBe(400);
    expect(await drafts()).toBe(0);
  });

  it("un lote que ya está en un borrador lo dice, y no se repite hasta anularlo", async () => {
    const { owner, rows, discard, drafts, centralId } = await scenario();
    const [onion] = (await rows()).filter((row) => row.sku === "ONION") as [Row];
    const exit = (await discard([onion])).body as Exit;

    const marked = await rows();
    expect(marked.map((row) => [row.sku, row.warehouse.id, row.draft?.folio ?? null])).toEqual(
      expect.arrayContaining([
        ["ONION", centralId, exit.folio],
        ["ADVIL", centralId, null],
      ]),
    );
    const again = await discard([onion]);
    expect(again.status).toBe(409);
    expect((again.body as { message: string }).message).toContain("La lista cambió");
    expect(await drafts()).toBe(1);

    const canceled = await owner.send("post", `/inventory/documents/${exit.id}/cancel`, {});
    expect(canceled.status).toBe(200);
    expect((await rows()).every((row) => row.draft === null)).toBe(true);
  });

  it("una salida hecha a mano también cuenta, solo en los lugares de donde tomaría", async () => {
    const { owner, rows, centralId, advil } = await scenario();
    const created = await owner.send("post", "/inventory/documents", {
      type: "exit",
      warehouseId: centralId,
    });
    const document = created.body as { id: string; folio: string };
    const marks = async () =>
      (await rows())
        .filter((row) => row.sku === "ADVIL")
        .map((row) => [row.warehouse.name, row.location, row.draft?.folio ?? null]);
    // La línea no dice ubicación, y toma primero de donde no la hay: ahí hay 5.
    const line = await owner.send("post", `/inventory/documents/${document.id}/lines`, {
      productId: advil.productId,
      lotCode: "CAD12",
      quantity: 2,
    });
    expect(await marks()).toEqual([
      ["Almacén Central", "", document.folio],
      ["Almacén Central", "A-03-45", null],
      ["Almacén Norte", "", null],
    ]);

    // Con 10 ya no le alcanza ahí, y también toma de la otra ubicación.
    const { id: lineId } = line.body as { id: string };
    await owner.send("patch", `/inventory/documents/${document.id}/lines/${lineId}`, {
      quantity: 10,
    });
    expect(await marks()).toEqual([
      ["Almacén Central", "", document.folio],
      ["Almacén Central", "A-03-45", document.folio],
      ["Almacén Norte", "", null],
    ]);
  });

  it("sacar solo lo que no tiene ubicación deja elegir el mismo lote en las demás", async () => {
    const { owner, rows, discard, stock } = await scenario();
    const place = async (location: string) =>
      (await rows()).find((row) => row.location === location && row.quantity !== "1") as Row;

    const first = (await discard([await place("")])).body as Exit;
    expect((await place("")).draft?.folio).toBe(first.folio);
    expect((await place("A-03-45")).draft).toBeNull();

    const second = await discard([await place("A-03-45")]);
    expect(second.status).toBe(201);
    const other = second.body as Exit;
    expect((await place("A-03-45")).draft?.folio).toBe(other.folio);
    // Y las dos se confirman: ninguna le quita piezas a la otra.
    for (const exit of [first, other]) {
      const confirmed = await owner.send("post", `/inventory/documents/${exit.id}/confirm`);
      expect(confirmed.status).toBe(201);
    }
    expect(await stock()).toBe(301);
  });

  it("dos clics a la vez crean una sola salida", async () => {
    const { rows, discard, drafts } = await scenario();
    const onion = (await rows()).filter((row) => row.sku === "ONION");

    const statuses = (await Promise.all([discard(onion), discard(onion)])).map((r) => r.status);

    expect(statuses.sort()).toEqual([201, 409]);
    expect(await drafts()).toBe(1);
  });

  it("lo que todavía se puede vender no entra, y entonces no se crea ninguna", async () => {
    const { rows, discard, drafts, centralId } = await scenario();
    const central = (await rows("?days=36500")).filter((row) => row.warehouse.id === centralId);
    expect(central.some((row) => row.expired)).toBe(true);
    expect(central.some((row) => !row.expired)).toBe(true);

    expect((await discard(central)).status).toBe(409);
    expect(await drafts()).toBe(0);
  });

  it("pide el permiso de movimientos y respeta las sucursales de cada quien", async () => {
    const { tenantId, userId, rows, discard, drafts, withPermissions, centralId, northId } =
      await scenario();
    const expired = await rows();
    const central = expired.filter((row) => row.warehouse.id === centralId);
    const north = expired.filter((row) => row.warehouse.id === northId);

    expect((await discard(central, withPermissions(["inventory:read"]))).status).toBe(403);

    await prisma.withTenantContext(tenantId, (tx) =>
      tx.userWarehouseScope.create({ data: { userId, warehouseId: northId, tenantId } }),
    );
    const scoped = withPermissions(["inventory:read", "inventory:movement"]);
    expect((await discard(central, scoped)).status).toBe(403);
    expect(await drafts()).toBe(0);
    expect((await discard(north, scoped)).status).toBe(201);
  });

  it("sin lotes, o con uno mal escrito, es un 400", async () => {
    const { owner, northId } = await scenario();
    for (const lots of [[], [{ lotId: "x", location: "" }]]) {
      const body = { warehouseId: northId, lots };
      expect((await owner.send("post", "/inventory/expiring/exits", body)).status).toBe(400);
    }
  });
});
