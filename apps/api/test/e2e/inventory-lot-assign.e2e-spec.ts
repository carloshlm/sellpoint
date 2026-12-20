import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  bearer,
  cargarStock,
  crearProducto,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * Asignar lote a lo que quedó «Sin lote».
 *
 * El caso del cliente: un producto nace SIN control por lote, recibe
 * mercancía y después se le prende el control. Esas piezas quedan como saldo
 * sin lote (`stock_by_warehouse − Σ stock_lots`), que no tiene fila propia y
 * por eso no se podía editar. La asignación las etiqueta con su lote y su
 * caducidad sin cambiar el total del almacén.
 */
interface StockRow {
  warehouseId: string;
  quantity: string;
  unlottedQuantity?: string | null;
  lots?: { lotCode: string; expiresAt: string | null; quantity: string }[];
}

interface KardexRow {
  direction: "entry" | "exit";
  reasonCode: string;
  quantity: string;
  lot: { lotCode: string } | null;
  document: { id: string; folio: string; type: string; status: string };
}

describe("Asignar lote a lo que quedó sin lote", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let almacen: string;
  const http = () => request(app.getHttpServer());

  const asignar = (productId: string, lots: unknown[], token = fx.token, extra: object = {}) =>
    http()
      .post(`/products/${productId}/lots/assign`)
      .set("Authorization", bearer(token))
      .send({ warehouseId: almacen, lots, ...extra });

  /** El producto del cliente: entra sin lote y después se le prende el control. */
  async function productoQueNacioSinLote(cantidad: number): Promise<string> {
    const { id } = await crearProducto(app, fx.token);
    await cargarStock(app, fx.token, almacen, id, cantidad);
    await http()
      .patch(`/products/${id}`)
      .set("Authorization", bearer(fx.token))
      .send({ tracksLots: true })
      .expect(200);
    return id;
  }

  async function stock(productId: string): Promise<StockRow> {
    const res = await http()
      .get(`/products/${productId}/stock`)
      .set("Authorization", bearer(fx.token))
      .expect(200);
    const fila = (res.body as { rows: StockRow[] }).rows.find((r) => r.warehouseId === almacen);
    if (!fila) {
      throw new Error("el almacén no salió en el stock del producto");
    }
    return fila;
  }

  async function kardex(productId: string): Promise<KardexRow[]> {
    const res = await http()
      .get(`/products/${productId}/kardex`)
      .query({ warehouseId: almacen })
      .set("Authorization", bearer(fx.token))
      .expect(200);
    return (res.body as { rows: KardexRow[] }).rows;
  }

  const documentos = () =>
    prisma.withTenantContext(fx.tenantId, (tx) => tx.inventoryDocument.count());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    fx = await registerTenant(app, "lot-assign");
    almacen = await almacenInicial(prisma, fx.tenantId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("reparte lo sin lote en dos lotes sin cambiar el total, y el kardex lo cuenta con un solo folio", async () => {
    const productId = await productoQueNacioSinLote(50);
    expect((await stock(productId)).unlottedQuantity).toBe("50");

    const res = await asignar(productId, [
      { lotCode: "l-a1", expiresAt: "2038-03-01", quantity: 30 },
      { lotCode: "L-B2", expiresAt: "2038-06-01", quantity: 20 },
    ]).expect(201);
    const { document } = res.body as { document: { id: string; folio: string } };

    const fila = await stock(productId);
    expect(fila.quantity).toBe("50");
    expect(fila.unlottedQuantity).toBeNull();
    expect(
      (fila.lots ?? []).map((l) => [l.lotCode, l.expiresAt?.slice(0, 10), l.quantity]),
    ).toEqual([
      ["L-A1", "2038-03-01", "30"],
      ["L-B2", "2038-06-01", "20"],
    ]);

    const asignacion = (await kardex(productId)).filter((r) => r.reasonCode === "lot_assignment");
    expect(
      asignacion
        .map((r) => [r.direction, r.lot?.lotCode ?? null, Number(r.quantity), r.document.folio])
        .sort(),
    ).toEqual(
      [
        ["entry", "L-A1", 30, document.folio],
        ["entry", "L-B2", 20, document.folio],
        ["exit", null, 50, document.folio],
      ].sort(),
    );

    const guardado = await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.inventoryDocument.findUniqueOrThrow({
        where: { id: document.id },
        select: { type: true, status: true, reasonCode: true, _count: { select: { lines: true } } },
      }),
    );
    expect(guardado).toEqual({
      type: "entry",
      status: "confirmed",
      reasonCode: "lot_assignment",
      _count: { lines: 2 },
    });

    // El detalle del documento no dice que el saldo subió: el total sigue en 50.
    const detalle = await http()
      .get(`/inventory/documents/${document.id}`)
      .set("Authorization", bearer(fx.token))
      .expect(200);
    const lineas = (detalle.body as { rows: { stockBefore: string; stockAfter: string }[] }).rows;
    expect(lineas.map((l) => [Number(l.stockBefore), Number(l.stockAfter)])).toEqual([
      [50, 50],
      [50, 50],
    ]);
  });

  it("asigna solo una parte: lo demás sigue sin lote", async () => {
    const productId = await productoQueNacioSinLote(50);

    await asignar(productId, [
      { lotCode: "PARCIAL", expiresAt: "2038-03-01", quantity: 10 },
    ]).expect(201);

    const fila = await stock(productId);
    expect(fila.quantity).toBe("50");
    expect(fila.unlottedQuantity).toBe("40");
    expect((fila.lots ?? []).map((l) => [l.lotCode, l.quantity])).toEqual([["PARCIAL", "10"]]);
  });

  /**
   * F10-SEC2 lote 6 (r3-9) — la asignación no guarda llave: si la respuesta
   * se pierde y la persona la vuelve a mandar, se repartía dos veces (40 en
   * el lote y 10 sin lote, de 50). El formulario manda lo que mostraba «Sin
   * lote» y el servidor lo compara con el saldo que ya tiene bloqueado.
   */
  it("reintentar con el «Sin lote» que ya cambió: 409, nada cambia y no reparte dos veces", async () => {
    const productId = await productoQueNacioSinLote(50);
    const lote = [{ lotCode: "L-7", expiresAt: "2038-03-01", quantity: 20 }];

    await asignar(productId, lote, fx.token, { expectedUnlotted: 50 }).expect(201);
    const antes = await documentos();

    const res = await asignar(productId, lote, fx.token, { expectedUnlotted: 50 }).expect(409);
    expect(res.body).toMatchObject({
      code: "inventory.lot_assign_unlotted_changed",
      message:
        "Las piezas sin lote cambiaron mientras asignabas: ahora hay 30. Revisa y vuelve a intentarlo.",
      // Lo que hay ahora, para que el formulario compare con eso el siguiente intento.
      unlotted: "30",
    });

    expect(await documentos()).toBe(antes);
    const fila = await stock(productId);
    expect(fila.quantity).toBe("50");
    expect(fila.unlottedQuantity).toBe("30");
    expect((fila.lots ?? []).map((l) => [l.lotCode, l.quantity])).toEqual([["L-7", "20"]]);
  });

  it("con el «Sin lote» al día, también con decimales, la asignación pasa", async () => {
    // A granel, para que el saldo sin lote lleve decimales.
    const queso = await http()
      .post("/products")
      .set("Authorization", bearer(fx.token))
      .send({ sku: `QSO-${Date.now()}`, name: "Queso Oaxaca", baseUnit: "kg", price: 185 })
      .expect(201);
    const productId = (queso.body as { id: string }).id;
    await cargarStock(app, fx.token, almacen, productId, 12.5);
    await http()
      .patch(`/products/${productId}`)
      .set("Authorization", bearer(fx.token))
      .send({ tracksLots: true })
      .expect(200);

    await asignar(
      productId,
      [{ lotCode: "DEC", expiresAt: "2038-03-01", quantity: 2.25 }],
      fx.token,
      { expectedUnlotted: 12.5 },
    ).expect(201);

    expect((await stock(productId)).unlottedQuantity).toBe("10.25");
  });

  it("no asigna más de lo que hay sin lote: 422 y nada cambia", async () => {
    const productId = await productoQueNacioSinLote(50);
    const antes = await documentos();

    const res = await asignar(productId, [
      { lotCode: "UNO", expiresAt: "2038-03-01", quantity: 30 },
      { lotCode: "DOS", expiresAt: "2038-03-01", quantity: 21 },
    ]).expect(422);
    expect(res.body).toMatchObject({ code: "inventory.lot_assign_exceeds_unlotted" });

    expect(await documentos()).toBe(antes);
    const fila = await stock(productId);
    expect(fila.unlottedQuantity).toBe("50");
    expect(fila.lots).toEqual([]);
  });

  it("un código que ya existe suma a ese lote; con otra caducidad, 409 y nada cambia", async () => {
    const productId = await productoQueNacioSinLote(50);
    await asignar(productId, [{ lotCode: "MISMO", expiresAt: "2038-03-01", quantity: 5 }]).expect(
      201,
    );

    await asignar(productId, [{ lotCode: "mismo", expiresAt: "2038-03-01", quantity: 10 }]).expect(
      201,
    );
    let fila = await stock(productId);
    expect((fila.lots ?? []).map((l) => [l.lotCode, l.quantity])).toEqual([["MISMO", "15"]]);
    expect(fila.unlottedQuantity).toBe("35");

    const antes = await documentos();
    const res = await asignar(productId, [
      { lotCode: "MISMO", expiresAt: "2039-01-01", quantity: 5 },
    ]).expect(409);
    expect(res.body).toMatchObject({ code: "inventory.lot_expiry_mismatch" });
    expect(await documentos()).toBe(antes);
    fila = await stock(productId);
    expect(
      (fila.lots ?? []).map((l) => [l.lotCode, l.expiresAt?.slice(0, 10), l.quantity]),
    ).toEqual([["MISMO", "2038-03-01", "15"]]);
  });

  it("acepta una caducidad pasada, igual que «Editar lote»", async () => {
    const productId = await productoQueNacioSinLote(8);

    await asignar(productId, [{ lotCode: "VIEJO", expiresAt: "2026-01-15", quantity: 8 }]).expect(
      201,
    );

    const fila = await stock(productId);
    expect(fila.lots).toEqual([
      expect.objectContaining({ lotCode: "VIEJO", quantity: "8", expired: true }),
    ]);
  });

  it("el mismo código dos veces en una asignación: 400 y nada cambia", async () => {
    const productId = await productoQueNacioSinLote(20);
    const antes = await documentos();

    await asignar(productId, [
      { lotCode: "REPE", expiresAt: "2038-03-01", quantity: 5 },
      { lotCode: "repe", expiresAt: "2038-03-01", quantity: 5 },
    ]).expect(400);

    expect(await documentos()).toBe(antes);
  });

  it("un producto sin control por lote: 422", async () => {
    const { id } = await crearProducto(app, fx.token);
    await cargarStock(app, fx.token, almacen, id, 10);

    const res = await asignar(id, [
      { lotCode: "NOPE", expiresAt: "2038-03-01", quantity: 5 },
    ]).expect(422);
    expect(res.body).toMatchObject({ code: "inventory.lot_not_tracked" });
  });

  it("el Cajero de fábrica, que no registra movimientos: 403", async () => {
    const productId = await productoQueNacioSinLote(10);
    const cajero = await usuarioConRol(app, fx, "seller", "cajero-lote");

    await asignar(
      productId,
      [{ lotCode: "CAJA", expiresAt: "2038-03-01", quantity: 5 }],
      cajero,
    ).expect(403);
    expect((await stock(productId)).unlottedQuantity).toBe("10");
  });

  /**
   * Orden de candados (verificación del 2026-12-19): una entrada crea la
   * cubeta del lote ANTES de bloquear el saldo. Si la asignación bloqueara el
   * saldo primero y creara la cubeta después, las dos se esperarían una a la
   * otra (40P01) y la asignación respondería 500. Aquí la entrada se detiene
   * justo entre esos dos pasos.
   */
  it("no se traba con una entrada que crea la cubeta del mismo lote al mismo tiempo", async () => {
    const productId = await productoQueNacioSinLote(50);
    const lote = await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.productLot.create({
        data: {
          tenantId: fx.tenantId,
          productId,
          lotCode: "DL",
          expiresAt: new Date("2038-03-01"),
        },
        select: { id: true },
      }),
    );
    let soltar!: () => void;
    const suelta = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    let avisar!: () => void;
    const cubetaCreada = new Promise<void>((resolve) => {
      avisar = resolve;
    });
    const entrada = prisma.withTenantContext(fx.tenantId, async (tx) => {
      // Paso 2 del ledger de una entrada: crea la cubeta (lote, sucursal, '').
      await tx.$executeRaw`
        INSERT INTO stock_lots (lot_id, warehouse_id, location, tenant_id, quantity, updated_at)
        VALUES (${lote.id}::uuid, ${almacen}::uuid, '', ${fx.tenantId}::uuid, 0, now())
        ON CONFLICT (lot_id, warehouse_id, location) DO NOTHING`;
      avisar();
      await suelta;
      // Paso 3: bloquea el saldo.
      await tx.$queryRaw`
        SELECT quantity FROM stock_by_warehouse
         WHERE product_id = ${productId}::uuid AND warehouse_id = ${almacen}::uuid
           FOR UPDATE`;
    });

    await cubetaCreada;
    const asignacion = asignar(productId, [
      { lotCode: "DL", expiresAt: "2038-03-01", quantity: 5 },
    ]).then((res) => res);
    // Tiempo para que la asignación llegue a esperar a la entrada.
    await new Promise((resolve) => setTimeout(resolve, 800));
    soltar();

    await expect(entrada).resolves.toBeUndefined();
    const res = await asignacion;
    expect(res.status).toBe(201);
    const fila = await stock(productId);
    expect(fila.quantity).toBe("50");
    expect((fila.lots ?? []).map((l) => [l.lotCode, l.quantity])).toEqual([["DL", "5"]]);
  });
});
