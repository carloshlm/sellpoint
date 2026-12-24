import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { startTestApp } from "./support/start-test-app";

/**
 * Elegir el lote de una salida (Carlos, 2026-12-23): «que sí te recomiende el
 * próximo a vencer pero que puedas elegir el lote que pondrás en la salida».
 *
 * Los datos son los de su captura: 180 piezas en el almacén, 50 en ST2 (vence
 * antes, y está en la ubicación O-01-02) y 130 en ST1 (vence después, sin
 * ubicación).
 */
describe("Elegir el lote de una salida (Carlos, 2026-12-23)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let tenantId: string;
  let almacenId: string;
  const OWNER_PASSWORD = "twelve-characters";
  const ST2_VENCE = "2037-02-28";
  const ST1_VENCE = "2037-05-28";

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    const email = `elegir-lote-${randomUUID()}@example.com`;
    await request(app.getHttpServer())
      .post("/auth/register-tenant")
      .send({
        tenantName: `Tenant elegir lote ${randomUUID()}`,
        email,
        password: OWNER_PASSWORD,
        firstName: "Ana",
        lastName: "Pérez",
        locale: "es",
      })
      .expect(201);
    const mailer = app.get<NoopMailer>(MAILER);
    const link = extractTokenFromLink(mailer.sent.find((m) => m.to === email)?.vars.link);
    await request(app.getHttpServer()).post("/auth/verify-email").send({ token: link }).expect(200);
    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email, password: OWNER_PASSWORD })
      .expect(200);
    token = (login.body as { accessToken: string }).accessToken;
    tenantId = (
      JSON.parse(Buffer.from(token.split(".")[1] as string, "base64").toString()) as {
        tenantId: string;
      }
    ).tenantId;
    almacenId = await prisma.withTenantContext(
      tenantId,
      async (tx) => (await tx.warehouse.findFirstOrThrow({ select: { id: true } })).id,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => {
    const con = (r: request.Test) => r.set("Authorization", `Bearer ${token}`);
    return {
      get: (path: string) => con(request(app.getHttpServer()).get(path)),
      post: (path: string, body: object = {}) =>
        con(request(app.getHttpServer()).post(path)).send(body),
      patch: (path: string, body: object) =>
        con(request(app.getHttpServer()).patch(path)).send(body),
    };
  };

  interface Cubeta {
    lotCode: string;
    expiresAt: string;
    location: string;
    quantity: number;
  }

  /** Un producto con esas cubetas y, si se pide, saldo sin lote. */
  async function producto(
    cubetas: Cubeta[] = [
      { lotCode: "ST2", expiresAt: ST2_VENCE, location: "O-01-02", quantity: 50 },
      { lotCode: "ST1", expiresAt: ST1_VENCE, location: "", quantity: 130 },
    ],
    sinLote = 0,
  ): Promise<{ productId: string; lots: Record<string, string> }> {
    return prisma.withTenantContext(tenantId, async (tx) => {
      const creado = await tx.product.create({
        data: {
          tenantId,
          sku: `BAR-${randomUUID().slice(0, 8)}`,
          name: "Oatmeal Bars",
          tracksLots: true,
        },
      });
      const lots: Record<string, string> = {};
      for (const cubeta of cubetas) {
        lots[cubeta.lotCode] ??= (
          await tx.productLot.create({
            data: {
              tenantId,
              productId: creado.id,
              lotCode: cubeta.lotCode,
              expiresAt: new Date(cubeta.expiresAt),
            },
          })
        ).id;
        await tx.stockLot.create({
          data: {
            tenantId,
            lotId: lots[cubeta.lotCode] as string,
            warehouseId: almacenId,
            location: cubeta.location,
            quantity: cubeta.quantity,
          },
        });
      }
      await tx.stockByWarehouse.create({
        data: {
          tenantId,
          productId: creado.id,
          warehouseId: almacenId,
          quantity: cubetas.reduce((suma, c) => suma + c.quantity, sinLote),
        },
      });
      return { productId: creado.id, lots };
    });
  }

  async function salida(
    header: object = { reasonCode: "adjustment", reasonNote: "Prueba" },
    type: "exit" | "entry" = "exit",
  ): Promise<string> {
    const doc = await http()
      .post("/inventory/documents", { type, warehouseId: almacenId })
      .expect(201);
    const { id } = doc.body as { id: string };
    await http().patch(`/inventory/documents/${id}`, header).expect(200);
    return id;
  }

  async function agregar(documentId: string, body: object): Promise<string> {
    const res = await http().post(`/inventory/documents/${documentId}/lines`, body).expect(201);
    return (res.body as { id: string }).id;
  }

  const elegir = (documentId: string, lineId: string, lotCode: string | null) =>
    http().patch(`/inventory/documents/${documentId}/lines/${lineId}`, { lotCode }).expect(200);

  interface Detalle {
    rows: {
      lotCode: string | null;
      newLot: boolean;
      lotPlan: { lotCode: string | null; quantity: string }[] | null;
      errors: { code: string; args?: Record<string, unknown> }[];
    }[];
    products: { lots?: unknown[]; unlotted?: string }[];
  }

  const detalle = async (documentId: string) =>
    (await http().get(`/inventory/documents/${documentId}`).expect(200)).body as Detalle;

  const plan = (d: Detalle, index = 0) =>
    d.rows[index]?.lotPlan?.map((take) => [take.lotCode, take.quantity]) ?? null;

  const confirmar = (documentId: string) =>
    http().post(`/inventory/documents/${documentId}/confirm`);

  /** Lo que se movió, como [lote, ubicación, cantidad], en el orden en que quedó. */
  async function movimientos(documentId: string) {
    const filas = await prisma.withTenantContext(tenantId, (tx) =>
      tx.stockMovement.findMany({
        where: { documentId },
        orderBy: { seq: "asc" },
        select: { quantity: true, location: true, lot: { select: { lotCode: true } } },
      }),
    );
    return filas.map((m) => [m.lot?.lotCode ?? null, m.location, m.quantity.toString()]);
  }

  /** El saldo de cada cubeta, como «lote|ubicación». */
  async function cubetas(productId: string) {
    const filas = await prisma.withTenantContext(tenantId, (tx) =>
      tx.stockLot.findMany({
        where: { warehouseId: almacenId, lot: { productId } },
        select: { location: true, quantity: true, lot: { select: { lotCode: true } } },
      }),
    );
    return Object.fromEntries(
      filas.map((f) => [`${f.lot.lotCode}|${f.location}`, f.quantity.toString()]),
    );
  }

  it("recomienda el que vence primero y ofrece cada lote con su caducidad y lo que hay", async () => {
    const { productId } = await producto();
    const id = await salida();
    await agregar(id, { productId, quantity: 10 });

    const borrador = await detalle(id);

    expect(plan(borrador)).toEqual([["ST2", "10"]]);
    expect(borrador.products[0]?.lots).toEqual([
      { lotCode: "ST2", expiresAt: `${ST2_VENCE}T00:00:00.000Z`, quantity: "50", expired: false },
      { lotCode: "ST1", expiresAt: `${ST1_VENCE}T00:00:00.000Z`, quantity: "130", expired: false },
    ]);

    // La lista es para elegir: un documento que ya no se edita no la trae.
    await confirmar(id).expect(201);
    expect((await detalle(id)).products[0]).not.toHaveProperty("lots");
  });

  it("marca los lotes vencidos y suma las ubicaciones del mismo lote", async () => {
    const { productId } = await producto([
      { lotCode: "VIEJO", expiresAt: "2026-01-31", location: "", quantity: 3 },
      { lotCode: "ST3", expiresAt: ST1_VENCE, location: "A-1", quantity: 4 },
      { lotCode: "ST3", expiresAt: ST1_VENCE, location: "B-1", quantity: 6 },
    ]);
    const id = await salida();
    await agregar(id, { productId, quantity: 1 });

    expect((await detalle(id)).products[0]?.lots).toEqual([
      expect.objectContaining({ lotCode: "VIEJO", quantity: "3", expired: true }),
      expect.objectContaining({ lotCode: "ST3", quantity: "10", expired: false }),
    ]);
  });

  it("dice cuánto hay sin lote, que saldría primero; en una salida por caducado no", async () => {
    const { productId } = await producto(undefined, 5);
    const id = await salida();
    await agregar(id, { productId, quantity: 8 });

    const borrador = await detalle(id);
    expect(borrador.products[0]?.unlotted).toBe("5");
    expect(plan(borrador)).toEqual([
      [null, "5"],
      ["ST2", "3"],
    ]);

    const caducado = await salida({ reasonCode: "expired", reasonNote: "Prueba" });
    await agregar(caducado, { productId, quantity: 8 });
    const baja = await detalle(caducado);
    expect(baja.products[0]).not.toHaveProperty("unlotted");
    expect(plan(baja)).toEqual([["ST2", "8"]]);
  });

  it("sin existencias sin lote no manda ese dato", async () => {
    const { productId } = await producto();
    const id = await salida();
    await agregar(id, { productId, quantity: 1 });

    expect((await detalle(id)).products[0]).not.toHaveProperty("unlotted");
  });

  it("una entrada no trae la lista: ahí el lote se escribe", async () => {
    const { productId } = await producto();
    const id = await salida({ reasonCode: "adjustment", reasonNote: "Prueba" }, "entry");
    await agregar(id, { productId, quantity: 1 });

    expect((await detalle(id)).products[0]).not.toHaveProperty("lots");
  });

  it("elegir ST1 saca de ST1 aunque ST2 venza antes, y se puede volver al recomendado", async () => {
    const { productId } = await producto();
    const id = await salida();
    const lineId = await agregar(id, { productId, quantity: 10 });

    await elegir(id, lineId, "ST1");
    const conLote = await detalle(id);
    expect(conLote.rows[0]).toMatchObject({ lotCode: "ST1", lotPlan: null, errors: [] });

    await elegir(id, lineId, null);
    expect(plan(await detalle(id))).toEqual([["ST2", "10"]]);

    await elegir(id, lineId, "ST1");
    await confirmar(id).expect(201);
    expect(await movimientos(id)).toEqual([["ST1", "", "10"]]);
    expect(await cubetas(productId)).toEqual({ "ST2|O-01-02": "50", "ST1|": "120" });
  });

  it("un lote guardado en una ubicación se elige sin tener que decir la ubicación", async () => {
    const { productId } = await producto();
    const id = await salida();
    await elegir(id, await agregar(id, { productId, quantity: 10 }), "ST2");

    expect((await detalle(id)).rows[0]?.errors).toEqual([]);
    await confirmar(id).expect(201);

    expect(await movimientos(id)).toEqual([["ST2", "O-01-02", "10"]]);
    expect(await cubetas(productId)).toEqual({ "ST2|O-01-02": "40", "ST1|": "130" });
  });

  it("un lote repartido en dos ubicaciones sale de las dos; con ubicación, solo de esa", async () => {
    const { productId } = await producto([
      { lotCode: "ST3", expiresAt: ST1_VENCE, location: "A-1", quantity: 4 },
      { lotCode: "ST3", expiresAt: ST1_VENCE, location: "B-1", quantity: 6 },
    ]);
    const id = await salida();
    await agregar(id, { productId, quantity: 1, lotCode: "ST3", location: "B-1" });
    await confirmar(id).expect(201);
    expect(await movimientos(id)).toEqual([["ST3", "B-1", "1"]]);

    const otra = await salida();
    await agregar(otra, { productId, quantity: 7, lotCode: "ST3" });
    await confirmar(otra).expect(201);
    expect(await movimientos(otra)).toEqual([
      ["ST3", "A-1", "4"],
      ["ST3", "B-1", "3"],
    ]);
  });

  it("el renglón automático no toma lo que otro renglón ya apartó, aunque vaya antes", async () => {
    const { productId } = await producto();
    const id = await salida();
    const elegido = await agregar(id, { productId, quantity: 30 });
    await elegir(id, elegido, "ST2");
    // El producto ya está, pero con lote elegido: agregarlo abre otro renglón.
    await agregar(id, { productId, quantity: 60 });

    const borrador = await detalle(id);
    expect(borrador.rows).toHaveLength(2);
    expect(plan(borrador, 1)).toEqual([
      ["ST2", "20"],
      ["ST1", "40"],
    ]);

    await confirmar(id).expect(201);
    expect(await movimientos(id)).toEqual([
      ["ST2", "O-01-02", "30"],
      ["ST2", "O-01-02", "20"],
      ["ST1", "", "40"],
    ]);

    // Y al revés: el automático es el primer renglón.
    const segundo = await producto();
    const inversa = await salida();
    await agregar(inversa, { productId: segundo.productId, quantity: 50 });
    await agregar(inversa, { productId: segundo.productId, quantity: 30, lotCode: "ST2" });
    expect(plan(await detalle(inversa))).toEqual([
      ["ST2", "20"],
      ["ST1", "30"],
    ]);
    await confirmar(inversa).expect(201);
    expect(await cubetas(segundo.productId)).toEqual({ "ST2|O-01-02": "0", "ST1|": "100" });
  });

  it("pedir más de lo que tiene el lote se avisa en el renglón y no se confirma", async () => {
    const { productId } = await producto();
    const id = await salida();
    await elegir(id, await agregar(id, { productId, quantity: 60 }), "ST2");

    expect((await detalle(id)).rows[0]?.errors).toEqual([
      expect.objectContaining({
        code: "inventory.insufficient_lot_stock",
        args: expect.objectContaining({ lotCode: "ST2", available: "50", requested: "60" }),
      }),
    ]);

    const res = await confirmar(id).expect(422);
    expect(res.body).toMatchObject({
      code: "inventory.insufficient_lot_stock",
      message: "El lote «ST2» tiene 50 y se piden 60.",
    });
    expect(await cubetas(productId)).toEqual({ "ST2|O-01-02": "50", "ST1|": "130" });
  });

  it("un código que no existe se avisa en el renglón, y una salida no crea lotes", async () => {
    const { productId } = await producto();
    const id = await salida();
    await agregar(id, { productId, quantity: 5, lotCode: "NOEXISTE" });

    const fila = (await detalle(id)).rows[0];
    expect(fila?.newLot).toBe(false);
    expect(fila?.errors).toEqual([
      expect.objectContaining({
        code: "inventory.insufficient_lot_stock",
        args: expect.objectContaining({ lotCode: "NOEXISTE", available: "0", requested: "5" }),
      }),
    ]);

    await confirmar(id).expect(422);
    const lotes = await prisma.withTenantContext(tenantId, (tx) =>
      tx.productLot.count({ where: { productId } }),
    );
    expect(lotes).toBe(2);
  });

  it("un traspaso manda el lote elegido", async () => {
    const { productId, lots } = await producto();
    const destino = await http()
      .post("/warehouses", { name: `Sucursal ${randomUUID().slice(0, 6)}` })
      .expect(201);
    const id = await salida({
      reasonCode: "transfer",
      linkedWarehouseId: (destino.body as { id: string }).id,
    });
    await elegir(id, await agregar(id, { productId, quantity: 10 }), "ST1");
    await confirmar(id).expect(201);

    const lineas = await prisma.withTenantContext(tenantId, (tx) =>
      tx.transferLine.findMany({
        where: { productId },
        select: { lotId: true, quantitySent: true },
      }),
    );
    expect(lineas.map((l) => [l.lotId, l.quantitySent.toString()])).toEqual([[lots.ST1, "10"]]);
  });
});
