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
      id: string;
      quantityInput: string | null;
      lotCode: string | null;
      excess?: { quantity: string; nextLotCode: string | null } | null;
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

  /** Cada renglón como [lote, cantidad capturada]. */
  const renglones = (d: Detalle) => d.rows.map((row) => [row.lotCode, row.quantityInput]);

  const avisos = (d: Detalle, index = 0) =>
    d.rows[index]?.errors.map((e) => [
      e.code,
      e.args?.lotCode ?? null,
      e.args?.available,
      e.args?.requested,
    ]);

  const pasar = (documentId: string, lineId: string | undefined) =>
    http().post(`/inventory/documents/${documentId}/lines/${lineId}/next-lot`);

  /** Una presentación más del producto, por si se saca en cajas. */
  const presentacion = (productId: string, name: string, factor: number) =>
    prisma.withTenantContext(
      tenantId,
      async (tx) =>
        (
          await tx.productPresentation.create({
            data: { tenantId, productId, name, factor, allowFractionalInput: false },
          })
        ).id,
    );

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

    expect(renglones(borrador)).toEqual([["ST2", "10"]]);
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
    expect(plan(borrador)).toEqual([[null, "5"]]);

    const caducado = await salida({ reasonCode: "expired", reasonNote: "Prueba" });
    await agregar(caducado, { productId, quantity: 8 });
    const baja = await detalle(caducado);
    expect(baja.products[0]).not.toHaveProperty("unlotted");
    expect(renglones(baja)).toEqual([["ST2", "8"]]);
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

  it("un renglón sin lote elegido no toma lo que otro ya apartó, aunque vaya antes", async () => {
    const { productId } = await producto();
    const id = await salida();
    // `null` explícito: el renglón que decide solo, como los borradores de antes.
    await agregar(id, { productId, quantity: 20, lotCode: null });
    await agregar(id, { productId, quantity: 30, lotCode: "ST2" });
    expect(plan(await detalle(id))).toEqual([["ST2", "20"]]);
    await confirmar(id).expect(201);
    expect(await cubetas(productId)).toEqual({ "ST2|O-01-02": "0", "ST1|": "130" });

    // Si lo elegido por otro vacía el lote, sigue con el que vence después.
    const segundo = await producto();
    const otra = await salida();
    await agregar(otra, { productId: segundo.productId, quantity: 20, lotCode: null });
    await agregar(otra, { productId: segundo.productId, quantity: 50, lotCode: "ST2" });
    expect(plan(await detalle(otra))).toEqual([["ST1", "20"]]);
    await confirmar(otra).expect(201);
    expect(await cubetas(segundo.productId)).toEqual({ "ST2|O-01-02": "0", "ST1|": "110" });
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

  /**
   * «Si pongo más piezas de las que un lote tiene creo que debería marcar error
   * ¿no? para que agregue otra línea con el siguiente lote» (Carlos,
   * 2026-12-23). Lo que se ve en el renglón es exactamente lo que sale.
   */
  describe("un renglón, un lote", () => {
    it("agregar el producto deja ELEGIDO el que vence primero", async () => {
      const { productId } = await producto();
      const id = await salida();
      await agregar(id, { productId });

      expect(renglones(await detalle(id))).toEqual([["ST2", null]]);
    });

    it("agregarlo otra vez abre otro renglón con el siguiente lote", async () => {
      const { productId } = await producto();
      const id = await salida();
      const primero = await agregar(id, { productId });
      // Sin cantidad todavía no falta nada: vuelve al mismo renglón.
      expect(await agregar(id, { productId })).toBe(primero);

      await http()
        .patch(`/inventory/documents/${id}/lines/${primero}`, { quantity: 10 })
        .expect(200);
      expect(await agregar(id, { productId })).not.toBe(primero);
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "10"],
        ["ST1", null],
      ]);
    });

    /** A ST1 le quedan 60: no es que no haya, es que ya tiene su renglón. */
    it("si todos los lotes ya tienen su renglón lo dice y no abre nada", async () => {
      const { productId } = await producto();
      const id = await salida();
      await agregar(id, { productId, quantity: 50 });
      await agregar(id, { productId, quantity: 70 });

      const res = await http().post(`/inventory/documents/${id}/lines`, { productId }).expect(409);
      expect(res.body).toMatchObject({
        code: "inventory.lots_already_on_lines",
        message: expect.stringMatching(
          /^Todos los lotes de «BAR-.+» con existencias ya tienen su renglón\. Cambia la cantidad ahí\.$/,
        ),
      });
      expect((await detalle(id)).rows).toHaveLength(2);
    });

    /** A ST3 le quedan 5 sueltas y no tiene renglón: «todos ya tienen el suyo» sería falso. */
    it("en cajas, si a los demás lotes no les alcanza para una completa, dice eso", async () => {
      const { productId } = await producto([
        { lotCode: "ST2", expiresAt: ST2_VENCE, location: "", quantity: 50 },
        { lotCode: "ST3", expiresAt: ST1_VENCE, location: "", quantity: 5 },
      ]);
      const presentationId = await presentacion(productId, "Caja con 12", 12);
      const id = await salida();
      await agregar(id, { productId, presentationId, quantity: 2 });

      const res = await http()
        .post(`/inventory/documents/${id}/lines`, { productId, presentationId })
        .expect(409);
      expect(res.body).toMatchObject({
        code: "inventory.no_lot_fits_package",
        message: expect.stringMatching(
          /^A ningún otro lote de «BAR-.+» le alcanza para «Caja con 12»\. Cambia la cantidad en su renglón o usa otra presentación\.$/,
        ),
      });
      expect((await detalle(id)).rows).toHaveLength(1);

      // Por pieza sí sale: esas 5 abren su renglón.
      await agregar(id, { productId, quantity: 26 });
      await agregar(id, { productId });
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "2"],
        ["ST2", "26"],
        ["ST3", null],
      ]);
    });

    /** Lo que sobra de un lote vencido no se completa con mercancía buena. */
    it("en una salida por caducado, lo que falta solo pasa a otro lote vencido", async () => {
      const vencidos = [
        { lotCode: "V1", expiresAt: "2026-01-31", location: "", quantity: 3 },
        { lotCode: "V2", expiresAt: "2026-02-28", location: "", quantity: 4 },
        { lotCode: "ST1", expiresAt: ST1_VENCE, location: "", quantity: 130 },
      ];
      const { productId } = await producto(vencidos);
      const id = await salida({ reasonCode: "expired", reasonNote: "Prueba" });
      const primero = await agregar(id, { productId, quantity: 10 });
      expect((await detalle(id)).rows[0]?.excess).toEqual({ quantity: "7", nextLotCode: "V2" });

      await http().post(`/inventory/documents/${id}/lines/${primero}/next-lot`).expect(200);
      const despues = await detalle(id);
      expect(renglones(despues)).toEqual([
        ["V1", "3"],
        ["V2", "7"],
      ]);
      expect(despues.rows[1]?.excess).toBeNull();
      expect(despues.rows[1]?.errors).toHaveLength(1);
    });

    it("otra presentación sí puede salir del mismo lote, si le cabe un empaque", async () => {
      const { productId } = await producto();
      const caja = await presentacion(productId, "Caja con 12", 12);
      const id = await salida();
      await agregar(id, { productId, quantity: 30 });
      await agregar(id, { productId, presentationId: caja, quantity: 1 });
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "30"],
        ["ST2", "1"],
      ]);

      // Con 45 apartadas quedan 5 en ST2: una caja de 12 ya no sale de ahí.
      const otra = await salida();
      await agregar(otra, { productId, quantity: 45 });
      await agregar(otra, { productId, presentationId: caja });
      expect(renglones(await detalle(otra))).toEqual([
        ["ST2", "45"],
        ["ST1", null],
      ]);
    });

    it("un producto con lotes y sin existencias entra igual, sin lote", async () => {
      const { productId } = await producto([]);
      const id = await salida();
      await agregar(id, { productId });
      expect(renglones(await detalle(id))).toEqual([[null, null]]);
    });

    it("en una entrada no elige nada: ahí el lote se escribe", async () => {
      const { productId } = await producto();
      const id = await salida({ reasonCode: "adjustment", reasonNote: "Prueba" }, "entry");
      const primero = await agregar(id, { productId, quantity: 5 });
      expect(await agregar(id, { productId, quantity: 2 })).toBe(primero);
      expect(renglones(await detalle(id))).toEqual([[null, "7"]]);
    });

    /**
     * «Me debería indicar desde que ingreso una cantidad mayor al stock de todo
     * el stock» (Carlos, 2026-12-23): entre ST2 y ST1 hay 180 y pidió 200.
     */
    it("pedir más que todos los lotes juntos dice el total y no ofrece pasar nada", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 200 });
      const cantidad = (quantity: number) =>
        http().patch(`/inventory/documents/${id}/lines/${lineId}`, { quantity }).expect(200);

      const deMas = await detalle(id);
      expect(avisos(deMas)).toEqual([["inventory.insufficient_stock", null, "180", "200"]]);
      expect(deMas.rows[0]?.excess).toBeNull();
      await confirmar(id).expect(422);

      // Con el total justo ya se puede repartir: vuelve el aviso del lote.
      await cantidad(180);
      const justo = await detalle(id);
      expect(avisos(justo)).toEqual([["inventory.insufficient_lot_stock", "ST2", "50", "180"]]);
      expect(justo.rows[0]?.excess).toEqual({ quantity: "130", nextLotCode: "ST1" });

      // Lo que ya apartó otro renglón no cuenta como disponible para este.
      await cantidad(200);
      await agregar(id, { productId, quantity: 10, lotCode: "ST1" });
      expect(avisos(await detalle(id))).toEqual([
        ["inventory.insufficient_stock", null, "170", "200"],
      ]);
    });

    it("pedir 160 avisa que ST2 tiene 50, y pasar lo que falta abre el renglón de ST1", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 160 });

      const antes = await detalle(id);
      expect(avisos(antes)).toEqual([["inventory.insufficient_lot_stock", "ST2", "50", "160"]]);
      expect(antes.rows[0]?.excess).toEqual({ quantity: "110", nextLotCode: "ST1" });
      await confirmar(id).expect(422);

      await pasar(id, lineId).expect(200);
      const despues = await detalle(id);
      expect(renglones(despues)).toEqual([
        ["ST2", "50"],
        ["ST1", "110"],
      ]);
      expect(despues.rows.flatMap((row) => row.errors)).toEqual([]);
      expect(despues.rows.map((row) => row.excess)).toEqual([null, null]);

      await confirmar(id).expect(201);
      expect(await movimientos(id)).toEqual([
        ["ST2", "O-01-02", "50"],
        ["ST1", "", "110"],
      ]);
    });

    it("pasarlo dos veces no mueve nada la segunda", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 160 });
      await pasar(id, lineId).expect(200);
      await pasar(id, lineId).expect(200);
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "50"],
        ["ST1", "110"],
      ]);
    });

    it("si el siguiente lote ya tiene su renglón, se suma ahí", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 10 });
      await agregar(id, { productId, quantity: 30 });
      await http()
        .patch(`/inventory/documents/${id}/lines/${lineId}`, { quantity: 70 })
        .expect(200);

      await pasar(id, lineId).expect(200);
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "50"],
        ["ST1", "50"],
      ]);
    });

    it("en cajas pasa las que no caben completas; si no cabe ninguna, cambia de lote", async () => {
      const { productId } = await producto();
      const caja = await presentacion(productId, "Caja con 12", 12);
      const id = await salida();
      const lineId = await agregar(id, { productId, presentationId: caja, quantity: 5 });
      expect((await detalle(id)).rows[0]?.excess).toEqual({ quantity: "1", nextLotCode: "ST1" });
      await pasar(id, lineId).expect(200);
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "4"],
        ["ST1", "1"],
      ]);

      const otra = await salida();
      await agregar(otra, { productId, quantity: 45 });
      const cajas = await agregar(otra, {
        productId,
        presentationId: caja,
        quantity: 2,
        lotCode: "ST2",
      });
      await pasar(otra, cajas).expect(200);
      expect(renglones(await detalle(otra))).toEqual([
        ["ST2", "45"],
        ["ST1", "2"],
      ]);
    });

    it("lo sin lote es su propio renglón: lo que falta pasa al lote que vence primero", async () => {
      const { productId } = await producto(undefined, 5);
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 8 });

      const antes = await detalle(id);
      expect(renglones(antes)).toEqual([[null, "8"]]);
      expect(avisos(antes)).toEqual([["inventory.insufficient_unlotted_stock", null, "5", "8"]]);
      expect(antes.rows[0]?.excess).toEqual({ quantity: "3", nextLotCode: "ST2" });
      const res = await confirmar(id).expect(422);
      expect(res.body).toMatchObject({
        code: "inventory.insufficient_unlotted_stock",
        message: "Sin lote hay 5 y se piden 8.",
      });

      await pasar(id, lineId).expect(200);
      expect(renglones(await detalle(id))).toEqual([
        [null, "5"],
        ["ST2", "3"],
      ]);
      await confirmar(id).expect(201);
      expect(await movimientos(id)).toEqual([
        [null, null, "5"],
        ["ST2", "O-01-02", "3"],
      ]);
    });

    it("si no alcanza ni con todos los lotes, el último se queda con el aviso y sin a dónde pasar", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 200 });
      await pasar(id, lineId).expect(200);

      const d = await detalle(id);
      expect(renglones(d)).toEqual([
        ["ST2", "50"],
        ["ST1", "150"],
      ]);
      expect(avisos(d, 1)).toEqual([["inventory.insufficient_lot_stock", "ST1", "130", "150"]]);
      expect(d.rows[1]?.excess).toBeNull();
      const res = await pasar(id, d.rows[1]?.id).expect(409);
      expect(res.body).toMatchObject({
        code: "inventory.no_more_lots",
        message: expect.stringMatching(/^No queda otro lote con existencias de «BAR-/),
      });
    });

    it("un borrador de antes, sin lote elegido, sigue la misma regla y queda con su lote", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 60, lotCode: null });

      const antes = await detalle(id);
      expect(plan(antes)).toEqual([["ST2", "50"]]);
      expect(avisos(antes)).toEqual([["inventory.insufficient_lot_stock", "ST2", "50", "60"]]);
      await confirmar(id).expect(422);

      // Agregar otra vez el producto ya no regresa el mismo renglón.
      await http()
        .patch(`/inventory/documents/${id}/lines/${lineId}`, { quantity: 50 })
        .expect(200);
      expect(await agregar(id, { productId, quantity: 1 })).not.toBe(lineId);
      expect(renglones(await detalle(id))).toEqual([
        [null, "50"],
        ["ST1", "1"],
      ]);

      await confirmar(id).expect(201);
      // Lo que salió queda escrito en el renglón.
      expect(renglones(await detalle(id))).toEqual([
        ["ST2", "50"],
        ["ST1", "1"],
      ]);
    });

    it("solo en un borrador, y solo un renglón de ese documento", async () => {
      const { productId } = await producto();
      const id = await salida();
      const lineId = await agregar(id, { productId, quantity: 10 });
      await pasar(id, randomUUID()).expect(404);
      await pasar(await salida(), lineId).expect(404);
      await confirmar(id).expect(201);
      await pasar(id, lineId).expect(409);
    });
  });
});
