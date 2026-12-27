import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { EntitlementsService } from "../../src/modules/billing/entitlements.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import {
  almacenInicial,
  BILLING_TEST_PASSWORD,
  bearer,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
import { extractTokenFromLink } from "./support/extract-token-from-link";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-CASHREASON-04 — pagar desde la caja, de punta a punta: todo entra por el
 * módulo de Gastos (`/expenses/cashbox/*`), así que sin el módulo es 402,
 * también al leer; el Cajero de fábrica paga con `pos:sell`; el Viewer, que
 * no vende, recibe 403. La forma de la respuesta es el contrato con el web.
 */
describe("Pagar desde la caja (F10-CASHREASON-04)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;
  let sinModulo: TenantFixture;
  let principal: string;
  let hielo: string;
  const http = () => request(app.getHttpServer());

  const PAGO = [
    "id",
    "folio",
    "amount",
    "description",
    "category",
    "createdAt",
    "createdBy",
    "status",
    "cancelable",
  ];

  const categorias = (token: string) =>
    http().get("/expenses/cashbox/categories").set("Authorization", bearer(token));
  const pagar = (
    token: string,
    body: Record<string, unknown>,
    llave: string | null = randomUUID(),
  ) => {
    const peticion = http().post("/expenses/cashbox").set("Authorization", bearer(token));
    return (llave === null ? peticion : peticion.set("Idempotency-Key", llave)).send(body);
  };
  const mensaje = (res: { body: unknown }) => (res.body as { message: string }).message;
  const anularPago = (token: string, id: string, body: Record<string, unknown>) =>
    http().post(`/expenses/cashbox/${id}/cancel`).set("Authorization", bearer(token)).send(body);
  const registrarEntrada = (token: string, body: Record<string, unknown>) =>
    http().post("/expenses/cashbox/entries").set("Authorization", bearer(token)).send(body);
  const retirar = (token: string, body: Record<string, unknown>) =>
    http().post("/expenses/cashbox/withdrawals").set("Authorization", bearer(token)).send(body);
  const abrirTurno = (token: string, openingCash: number, warehouseId = principal) =>
    http()
      .post("/pos/session")
      .set("Authorization", bearer(token))
      .send({ warehouseId, openingCash })
      .expect(201);
  const totalesDelTurno = async (token: string) =>
    (await http().get("/pos/session/totals").set("Authorization", bearer(token)).expect(200))
      .body as Record<string, unknown>;

  /** Una categoría de la caja, como la manda `GET /expenses/cashbox/categories`. */
  type DeCaja = {
    id: string;
    code: string;
    name: string;
    needsNote: boolean;
    affectsProfit: boolean;
  };
  type ListasDeCaja = { payments: DeCaja[]; entries: DeCaja[]; withdrawals: DeCaja[] };
  const listas = async (token: string) =>
    (await categorias(token).expect(200)).body as ListasDeCaja;
  /** El id de una categoría sembrada del negocio, por su código. */
  const sembrada = async (tenantId: string, code: string) =>
    (
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.expenseCategory.findFirstOrThrow({ where: { tenantId, code }, select: { id: true } }),
      )
    ).id;

  /** La forma de un movimiento de efectivo (`CashMovement`), con su categoría. */
  const MOVIMIENTO = [
    "id",
    "type",
    "reason",
    "amount",
    "note",
    "authorized",
    "status",
    "createdAt",
    "createdBy",
    "canceledAt",
    "canceledBy",
    "cancelReason",
    "category",
  ];

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    // El trial Plus trae Gastos incluido (F9-PLANMOD).
    negocio = await registerTenant(app, "cashpay");
    principal = await almacenInicial(prisma, negocio.tenantId);
    hielo = (
      (
        await http()
          .post("/expenses/categories")
          .set("Authorization", bearer(negocio.token))
          .send({ name: "Hielo", cashboxEnabled: true })
          .expect(201)
      ).body as { id: string }
    ).id;

    // Un Free NO incluye Gastos: el plan contratado se fija en la fila y se
    // limpia la caché de entitlements, como en `expenses.e2e-spec.ts`.
    sinModulo = await registerTenant(app, "cashpay-free");
    await prisma.withTenantContext(sinModulo.tenantId, async (tx) => {
      const free = await tx.plan.findUniqueOrThrow({ where: { code: "free" } });
      await tx.tenantSubscription.update({
        where: { tenantId: sinModulo.tenantId },
        data: { planId: free.id },
      });
    });
    await app.get(EntitlementsService).invalidate(sinModulo.tenantId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("sin el módulo de Gastos es 402, también al leer las categorías", async () => {
    await categorias(sinModulo.token).expect(402);
    await pagar(sinModulo.token, { categoryId: randomUUID(), amount: 10 }).expect(402);
    await registrarEntrada(sinModulo.token, { categoryId: randomUUID(), amount: 10 }).expect(402);
    await retirar(sinModulo.token, { categoryId: randomUUID(), amount: 10 }).expect(402);
    await anularPago(sinModulo.token, randomUUID(), { reason: "Duplicado" }).expect(402);
  });

  it("el Viewer, que no vende, recibe 403 al leer y al pagar", async () => {
    const viewer = await usuarioConRol(app, negocio, "viewer", "cashpay-viewer");
    await categorias(viewer).expect(403);
    await pagar(viewer, { categoryId: hielo, amount: 10 }).expect(403);
    await registrarEntrada(viewer, { categoryId: hielo, amount: 10 }).expect(403);
    await retirar(viewer, { categoryId: hielo, amount: 10 }).expect(403);
    await anularPago(viewer, randomUUID(), { reason: "Duplicado" }).expect(403);
  });

  it("el Cajero ve las categorías marcadas y paga con 201: el esperado baja y no hay movimiento", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashpay-cajero");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: principal, openingCash: 500 })
      .expect(201);

    const lista = await listas(cajero);
    expect(Object.keys(lista)).toEqual(["payments", "entries", "withdrawals"]);
    expect(lista.payments.map((c) => c.name)).toEqual(["Hielo"]);
    expect(Object.keys(lista.payments[0] ?? {})).toEqual([
      "id",
      "code",
      "name",
      "needsNote",
      "affectsProfit",
    ]);
    expect(lista.payments[0]?.needsNote).toBe(false);
    // F10-CASHCAT-01: el negocio nace con los ocho motivos fijos, en su orden
    // y con «Otro» al final; solo «Otro» pide nota.
    expect(lista.entries.map((c) => [c.code, c.name, c.needsNote])).toEqual([
      ["cash_in_change_fund", "Fondo para cambio", false],
      ["cash_in_safe", "De la caja fuerte", false],
      ["cash_in_owner", "Aportación del dueño", false],
      ["cash_in_other", "Otro", true],
    ]);
    expect(lista.withdrawals.map((c) => [c.code, c.name, c.needsNote])).toEqual([
      ["cash_out_safe", "A la caja fuerte", false],
      ["cash_out_bank_deposit", "Depósito al banco", false],
      ["cash_out_owner", "Retiro del dueño", false],
      ["cash_out_other", "Otro", true],
    ]);

    const llave = randomUUID();
    const alta = await pagar(cajero, { categoryId: hielo, amount: 80 }, llave).expect(201);
    expect(Object.keys(alta.body as object)).toEqual(PAGO);
    expect(alta.body).toMatchObject({
      amount: "80",
      description: "Hielo",
      category: { id: hielo, name: "Hielo" },
      status: "active",
      cancelable: true,
    });
    // La repetida con la misma llave: el MISMO gasto, también con 201.
    const repetida = await pagar(cajero, { categoryId: hielo, amount: 80 }, llave).expect(201);
    expect(repetida.body).toEqual(alta.body);

    const totales = await http()
      .get("/pos/session/totals")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect(totales.body).toMatchObject({ expectedCash: "420", cashOut: "0" });
    const movimientos = await http()
      .get("/pos/session/movements")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect((movimientos.body as { movements: unknown[] }).movements).toEqual([]);
  });

  it("sin la llave es 400, y las reglas responden con su mensaje traducido", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashpay-reglas");
    const sinTurno = await pagar(cajero, { categoryId: hielo, amount: 10 }).expect(409);
    expect(mensaje(sinTurno)).toBe("Abre un turno antes de vender.");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: principal, openingCash: 50 })
      .expect(201);

    const sinLlave = await pagar(cajero, { categoryId: hielo, amount: 10 }, null).expect(400);
    expect(mensaje(sinLlave)).toContain("llave del gasto");
    await pagar(cajero, { categoryId: hielo, amount: 10 }, "no-es-un-uuid").expect(400);

    const noAlcanza = await pagar(cajero, { categoryId: hielo, amount: 80 }).expect(422);
    expect(mensaje(noAlcanza)).toContain("50.00");
    const renta = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.expenseCategory.findFirstOrThrow({
        where: { tenantId: negocio.tenantId, code: "rent" },
        select: { id: true },
      }),
    );
    const sinMarca = await pagar(cajero, { categoryId: renta.id, amount: 10 }).expect(422);
    expect(mensaje(sinMarca)).toContain("«Desde la caja»");
    await pagar(cajero, { categoryId: randomUUID(), amount: 10 }).expect(404);
  });
  /**
   * F10-CASHREASON-05 — la entrada con motivo del catálogo: el Cajero la
   * registra con una categoría de entrada de efectivo y sin código; responde
   * el movimiento con su categoría, sube el esperado y la lista del turno la
   * trae. `POST /pos/session/movements` sigue sin aceptar categoría.
   */
  it("el Cajero registra una entrada del catálogo: 201 con su categoría y el esperado sube", async () => {
    const abono = (
      (
        await http()
          .post("/expenses/categories")
          .set("Authorization", bearer(negocio.token))
          .send({ name: "Abono de un cliente", kind: "cash_in" })
          .expect(201)
      ).body as { id: string }
    ).id;
    // Con código en el negocio: una entrada no lo pide.
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({ discountCode: "1234" })
      .expect(200);
    const cajero = await usuarioConRol(app, negocio, "seller", "cashpay-entrada");
    const sinTurno = await registrarEntrada(cajero, { categoryId: abono, amount: 10 }).expect(409);
    expect(mensaje(sinTurno)).toBe("Abre un turno antes de vender.");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: principal, openingCash: 100 })
      .expect(201);

    const alta = await registrarEntrada(cajero, { categoryId: abono, amount: 200 }).expect(201);

    expect(Object.keys(alta.body as object)).toEqual(MOVIMIENTO);
    expect(alta.body).toMatchObject({
      type: "in",
      reason: "other",
      amount: "200",
      note: null,
      authorized: false,
      status: "active",
      category: { id: abono, name: "Abono de un cliente" },
    });
    const totales = await http()
      .get("/pos/session/totals")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect(totales.body).toMatchObject({ expectedCash: "300", cashIn: "200" });

    // Una de gasto no es motivo de entrada, y el mensaje sale traducido.
    const deGasto = await registrarEntrada(cajero, { categoryId: hielo, amount: 10 }).expect(422);
    expect((deGasto.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    await registrarEntrada(cajero, { categoryId: randomUUID(), amount: 10 }).expect(404);
    await registrarEntrada(cajero, { categoryId: abono, amount: 0 }).expect(400);

    // El POS no cambia su contrato: no acepta categoría.
    await http()
      .post("/pos/session/movements")
      .set("Authorization", bearer(cajero))
      .send({ type: "in", reason: "other", amount: 10, note: "Cambio", categoryId: abono })
      .expect(400);
  });

  /**
   * F10-CASHREASON-06 — el cajero anula su pago: 200 con el pago anulado (la
   * forma del contrato), el esperado vuelve a subir; sin motivo, 400; dos
   * veces, 409; el de otro cajero, 404.
   */
  it("el Cajero anula su pago con motivo: 200, el esperado sube; sin motivo 400, dos veces 409", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashpay-anula");
    const otro = await usuarioConRol(app, negocio, "seller", "cashpay-anula-otro");
    for (const token of [cajero, otro]) {
      await http()
        .post("/pos/session")
        .set("Authorization", bearer(token))
        .send({ warehouseId: principal, openingCash: 500 })
        .expect(201);
    }
    const pago = (await pagar(cajero, { categoryId: hielo, amount: 80, code: "1234" }).expect(201))
      .body as { id: string };

    const sinMotivo = await anularPago(cajero, pago.id, {}).expect(400);
    expect(mensaje(sinMotivo)).toContain("al menos 3 caracteres");
    await anularPago(cajero, pago.id, { reason: "x".repeat(301) }).expect(400);
    await anularPago(otro, pago.id, { reason: "No es mío" }).expect(404);
    await anularPago(cajero, "no-es-un-id", { reason: "Duplicado" }).expect(400);

    const anulado = await anularPago(cajero, pago.id, { reason: "Duplicado" }).expect(200);

    expect(Object.keys(anulado.body as object)).toEqual(PAGO);
    expect(anulado.body).toMatchObject({ id: pago.id, status: "canceled", cancelable: false });
    const totales = await http()
      .get("/pos/session/totals")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect(totales.body).toMatchObject({ expectedCash: "500" });
    const dosVeces = await anularPago(cajero, pago.id, { reason: "Duplicado" }).expect(409);
    expect(mensaje(dosVeces)).toBe("Ese gasto ya está anulado.");
  });

  /**
   * F10-CASHCAT-01 — la caja solo ofrece lo que el dueño dejó activo y con
   * «Desde la caja», en las tres listas; por `sortOrder` y nombre, con «Otro»
   * al final. Lo que no ofrece, tampoco lo acepta: 422 y nada se registra.
   */
  it("las listas de la caja solo traen lo activo y con «Desde la caja», con «Otro» al final", async () => {
    const filtros = await registerTenant(app, "cashcat-listas");
    const admin = (metodo: "post" | "patch", url: string, body: Record<string, unknown>) =>
      http()[metodo](url).set("Authorization", bearer(filtros.token)).send(body);
    const crear = async (body: Record<string, unknown>) =>
      ((await admin("post", "/expenses/categories", body).expect(201)).body as { id: string }).id;

    const abono = await crear({ name: "Abono de un cliente", kind: "cash_in" });
    const prestamo = await crear({ name: "Préstamo", kind: "cash_in", cashboxEnabled: false });
    await crear({ name: "Pago de la tanda", kind: "cash_out", sortOrder: 5 });
    const propina = await crear({
      name: "Propina del mesero",
      kind: "cash_out",
      cashboxEnabled: false,
    });
    const deLaCajaFuerte = await sembrada(filtros.tenantId, "cash_in_safe");
    const alBanco = await sembrada(filtros.tenantId, "cash_out_bank_deposit");
    await admin("patch", `/expenses/categories/${deLaCajaFuerte}`, { isActive: false }).expect(200);
    await admin("patch", `/expenses/categories/${alBanco}`, { cashboxEnabled: false }).expect(200);

    const cajero = await usuarioConRol(app, filtros, "seller", "cashcat-listas-cajero");
    const lista = await listas(cajero);

    expect(lista.payments).toEqual([]);
    // «Abono de un cliente» quedó con un orden mayor que «Otro» (30) y aun así
    // «Otro» va al final; «Pago de la tanda» (5) se acomoda por su orden.
    expect(lista.entries.map((c) => c.name)).toEqual([
      "Fondo para cambio",
      "Aportación del dueño",
      "Abono de un cliente",
      "Otro",
    ]);
    expect(lista.entries.find((c) => c.id === abono)?.needsNote).toBe(false);
    expect(lista.withdrawals.map((c) => c.name)).toEqual([
      "A la caja fuerte",
      "Pago de la tanda",
      "Retiro del dueño",
      "Otro",
    ]);

    await abrirTurno(cajero, 500, await almacenInicial(prisma, filtros.tenantId));
    for (const categoryId of [prestamo, deLaCajaFuerte]) {
      const rebote = await registrarEntrada(cajero, { categoryId, amount: 10 }).expect(422);
      expect((rebote.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    }
    for (const categoryId of [alBanco, propina]) {
      const rebote = await retirar(cajero, { categoryId, amount: 10 }).expect(422);
      expect((rebote.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    }
    const movimientos = await http()
      .get("/pos/session/movements")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect((movimientos.body as { movements: unknown[] }).movements).toEqual([]);

    // La marca se vuelve a poner y el cajero la ve otra vez: la decide el dueño.
    await admin("patch", `/expenses/categories/${alBanco}`, { cashboxEnabled: true }).expect(200);
    expect((await listas(cajero)).withdrawals.map((c) => c.name)).toContain("Depósito al banco");
  });

  /**
   * F10-CASHCAT-01 — una entrada con un motivo sembrado guarda el motivo fijo
   * de la categoría; el «Otro» sembrado pide nota con el MISMO error que el
   * «Otro» de `POST /pos/session/movements`.
   */
  it("una entrada con un motivo sembrado guarda su motivo fijo, y «Otro» pide nota como el POS", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashcat-entrada");
    await abrirTurno(cajero, 100);
    const fondo = await sembrada(negocio.tenantId, "cash_in_change_fund");
    const otro = await sembrada(negocio.tenantId, "cash_in_other");

    const alta = await registrarEntrada(cajero, { categoryId: fondo, amount: 50 }).expect(201);
    expect(Object.keys(alta.body as object)).toEqual(MOVIMIENTO);
    expect(alta.body).toMatchObject({
      type: "in",
      reason: "change_fund",
      amount: "50",
      note: null,
      authorized: false,
      status: "active",
      category: { id: fondo, name: "Fondo para cambio" },
    });

    const delPos = await http()
      .post("/pos/session/movements")
      .set("Authorization", bearer(cajero))
      .send({ type: "in", reason: "other", amount: 10 })
      .expect(400);
    for (const note of [undefined, "   "]) {
      const sinNota = await registrarEntrada(cajero, { categoryId: otro, amount: 10, note }).expect(
        400,
      );
      expect(mensaje(sinNota)).toBe("Con el motivo «Otro», escribe una nota.");
      expect(sinNota.body).toMatchObject({
        code: (delPos.body as { code: string }).code,
        message: mensaje(delPos),
      });
    }
    const conNota = await registrarEntrada(cajero, {
      categoryId: otro,
      amount: 10,
      note: "Cambio del vecino",
    }).expect(201);
    expect(conNota.body).toMatchObject({
      type: "in",
      reason: "other",
      note: "Cambio del vecino",
      category: { id: otro, name: "Otro" },
    });

    // Una de retiro no es motivo de entrada.
    const deRetiro = await registrarEntrada(cajero, {
      categoryId: await sembrada(negocio.tenantId, "cash_out_safe"),
      amount: 10,
    }).expect(422);
    expect((deRetiro.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    expect(await totalesDelTurno(cajero)).toMatchObject({ expectedCash: "160", cashIn: "60" });
  });

  /**
   * F10-CASHCAT-01 — el RETIRO con motivo del catálogo (un traslado): las
   * mismas protecciones que un retiro de `POST /pos/session/movements` y en el
   * mismo orden (turno, código, cajón), la categoría de retiro activa y
   * marcada, y la nota del «Otro». Es un movimiento y nunca un gasto: baja el
   * esperado, no toca Gastos, se anula como cualquier movimiento y el detalle
   * de «Cierres de turno» dice el nombre de su categoría.
   */
  it("el Cajero retira con un motivo del catálogo: las protecciones del retiro, 201 y nunca un gasto", async () => {
    await http()
      .patch("/tenants/me")
      .set("Authorization", bearer(negocio.token))
      .send({ discountCode: "1234" })
      .expect(200);
    const cajero = await usuarioConRol(app, negocio, "seller", "cashcat-retiro");
    const aCajaFuerte = await sembrada(negocio.tenantId, "cash_out_safe");
    const otro = await sembrada(negocio.tenantId, "cash_out_other");

    const sinTurno = await retirar(cajero, { categoryId: aCajaFuerte, amount: 10 }).expect(409);
    expect(mensaje(sinTurno)).toBe("Abre un turno antes de vender.");
    const turno = (await abrirTurno(cajero, 500)).body as { id: string };

    // El código va antes que el cajón: sin código, aunque no alcance, pide el código.
    const sinCodigo = await retirar(cajero, { categoryId: aCajaFuerte, amount: 900 }).expect(422);
    expect((sinCodigo.body as { code: string }).code).toBe("pos.cash_movement_code_required");
    const equivocado = await retirar(cajero, {
      categoryId: aCajaFuerte,
      amount: 10,
      code: "9999",
    }).expect(403);
    expect((equivocado.body as { code: string }).code).toBe("pos.discount_code_invalid");
    const noAlcanza = await retirar(cajero, {
      categoryId: aCajaFuerte,
      amount: 900,
      code: "1234",
    }).expect(422);
    expect((noAlcanza.body as { code: string }).code).toBe("pos.cash_out_exceeds_drawer");
    expect(mensaje(noAlcanza)).toContain("500.00");

    const alta = await retirar(cajero, {
      categoryId: aCajaFuerte,
      amount: 200,
      code: "1234",
    }).expect(201);
    expect(Object.keys(alta.body as object)).toEqual(MOVIMIENTO);
    expect(alta.body).toMatchObject({
      type: "out",
      reason: "safe",
      amount: "200",
      note: null,
      authorized: true,
      status: "active",
      canceledAt: null,
      category: { id: aCajaFuerte, name: "A la caja fuerte" },
    });

    // «Otro» pide nota, como en el POS; con ella, pasa.
    const sinNota = await retirar(cajero, { categoryId: otro, amount: 50, code: "1234" }).expect(
      400,
    );
    expect(mensaje(sinNota)).toBe("Con el motivo «Otro», escribe una nota.");
    const conNota = await retirar(cajero, {
      categoryId: otro,
      amount: 50,
      note: "Cambio para la otra caja",
      code: "1234",
    }).expect(201);
    expect(conNota.body).toMatchObject({
      type: "out",
      reason: "other",
      note: "Cambio para la otra caja",
      category: { id: otro, name: "Otro" },
    });
    expect(await totalesDelTurno(cajero)).toMatchObject({ expectedCash: "250", cashOut: "250" });

    // Lo que no es una categoría de retiro de este negocio, o no es un retiro válido.
    const deEntrada = await retirar(cajero, {
      categoryId: await sembrada(negocio.tenantId, "cash_in_change_fund"),
      amount: 10,
      code: "1234",
    }).expect(422);
    expect((deEntrada.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    const deGasto = await retirar(cajero, { categoryId: hielo, amount: 10, code: "1234" }).expect(
      422,
    );
    expect((deGasto.body as { code: string }).code).toBe("expenses.category_not_for_cashbox");
    await retirar(cajero, { categoryId: randomUUID(), amount: 10, code: "1234" }).expect(404);
    await retirar(cajero, {
      categoryId: await sembrada(sinModulo.tenantId, "cash_out_safe"),
      amount: 10,
      code: "1234",
    }).expect(404);
    await retirar(cajero, { categoryId: aCajaFuerte, amount: 0, code: "1234" }).expect(400);
    await retirar(cajero, { amount: 10, code: "1234" }).expect(400);
    await retirar(cajero, {
      categoryId: aCajaFuerte,
      amount: 10,
      code: "1234",
      type: "out",
    }).expect(400);

    // Un traslado nunca es un gasto: la lista del turno lo trae como movimiento.
    const delTurno = (
      await http().get("/pos/session/movements").set("Authorization", bearer(cajero)).expect(200)
    ).body as { movements: Record<string, unknown>[]; payments: unknown[] };
    expect(delTurno.payments).toEqual([]);
    expect(delTurno.movements.map((m) => m.category)).toEqual([
      { id: otro, name: "Otro" },
      { id: aCajaFuerte, name: "A la caja fuerte" },
    ]);
    const gastos = await prisma.withTenantContext(negocio.tenantId, (tx) =>
      tx.expense.count({ where: { tenantId: negocio.tenantId, cashboxSessionId: turno.id } }),
    );
    expect(gastos).toBe(0);

    // El detalle de «Cierres de turno» nombra la categoría.
    const detalle = (
      await http()
        .get(`/reports/shifts/${turno.id}`)
        .set("Authorization", bearer(negocio.token))
        .expect(200)
    ).body as { movements: Record<string, unknown>[] };
    expect(detalle.movements.map((m) => [m.type, m.reason, m.category])).toEqual([
      ["out", "safe", { id: aCajaFuerte, name: "A la caja fuerte" }],
      ["out", "other", { id: otro, name: "Otro" }],
    ]);

    // Se anula como cualquier movimiento, y el esperado vuelve a subir.
    const anulado = await http()
      .post(`/pos/session/movements/${(alta.body as { id: string }).id}/cancel`)
      .set("Authorization", bearer(cajero))
      .send({ reason: "Se capturó dos veces" })
      .expect(200);
    expect(anulado.body).toMatchObject({
      status: "canceled",
      cancelReason: "Se capturó dos veces",
      category: { id: aCajaFuerte, name: "A la caja fuerte" },
    });
    expect(await totalesDelTurno(cajero)).toMatchObject({ expectedCash: "450", cashOut: "50" });
  });

  /**
   * F10-CASHCAT-01 — `POST /pos/session/movements` (el camino sin el módulo de
   * Gastos) no cambia: la lista fija de motivos, sin categoría.
   */
  it("POST /pos/session/movements sigue igual: motivos fijos y sin categoryId", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashcat-pos");
    await abrirTurno(cajero, 300);
    const registrar = (body: Record<string, unknown>) =>
      http().post("/pos/session/movements").set("Authorization", bearer(cajero)).send(body);
    const aCajaFuerte = await sembrada(negocio.tenantId, "cash_out_safe");

    await registrar({
      type: "out",
      reason: "safe",
      amount: 10,
      code: "1234",
      categoryId: aCajaFuerte,
    }).expect(400);
    const retiro = await registrar({
      type: "out",
      reason: "safe",
      amount: 10,
      code: "1234",
    }).expect(201);
    expect(Object.keys(retiro.body as object)).toEqual(MOVIMIENTO);
    expect(retiro.body).toMatchObject({
      type: "out",
      reason: "safe",
      amount: "10",
      authorized: true,
      category: null,
    });
    const entrada = await registrar({ type: "in", reason: "change_fund", amount: 20 }).expect(201);
    expect(entrada.body).toMatchObject({ type: "in", reason: "change_fund", category: null });
    expect(await totalesDelTurno(cajero)).toMatchObject({ expectedCash: "310" });
  });

  /**
   * F10-CASHCAT-02 — quién ve cada motivo en la caja, por rol, con el ejemplo
   * de Carlos: «Retiro del dueño» solo para el Administrador y «Fondo para
   * cambio» para el Administrador y el Cajero. Un negocio propio, para no
   * mover los motivos que miran los casos de arriba. La misma regla al listar
   * y al registrar, y el Administrador también obedece la lista.
   */
  describe("los motivos por rol (F10-CASHCAT-02)", () => {
    type RolDeFabrica = "admin" | "manager" | "seller" | "viewer";
    let porRol: TenantFixture;
    let almacen: string;
    let rol: Record<RolDeFabrica, string>;
    let cajero: string;
    let retiroDelDueno: string;
    let fondoParaCambio: string;
    let propinas: string;

    const editar = (id: string, body: Record<string, unknown>) =>
      http()
        .patch(`/expenses/categories/${id}`)
        .set("Authorization", bearer(porRol.token))
        .send(body);
    const crearCategoria = async (body: Record<string, unknown>) =>
      (
        (
          await http()
            .post("/expenses/categories")
            .set("Authorization", bearer(porRol.token))
            .send(body)
            .expect(201)
        ).body as { id: string }
      ).id;
    const codigos = (lista: DeCaja[]) => lista.map((c) => c.code);
    const codigoDe = (res: { body: unknown }) => (res.body as { code: string }).code;

    /** Un usuario con VARIOS roles (`usuarioConRol` da uno solo), ya con sesión. */
    const usuarioConRoles = async (roleIds: string[], prefix: string) => {
      const email = `${prefix}-${randomUUID()}@example.com`;
      await http()
        .post("/users")
        .set("Authorization", bearer(porRol.token))
        .send({ email, firstName: "Dana", lastName: "Doble", roleIds })
        .expect(201);
      const enviado = app
        .get<NoopMailer>(MAILER)
        .sent.filter((m) => m.to === email)
        .at(-1);
      await http()
        .post("/auth/reset-password")
        .send({ token: extractTokenFromLink(enviado?.vars.link), password: BILLING_TEST_PASSWORD })
        .expect(204);
      const login = await http()
        .post("/auth/login")
        .send({ email, password: BILLING_TEST_PASSWORD })
        .expect(200);
      return (login.body as { accessToken: string }).accessToken;
    };

    beforeAll(async () => {
      porRol = await registerTenant(app, "cashrole");
      almacen = await almacenInicial(prisma, porRol.tenantId);
      const roles = (
        await http().get("/roles").set("Authorization", bearer(porRol.token)).expect(200)
      ).body as { id: string; systemKey: RolDeFabrica | null }[];
      rol = Object.fromEntries(
        roles.filter((r) => r.systemKey !== null).map((r) => [r.systemKey, r.id]),
      ) as Record<RolDeFabrica, string>;

      retiroDelDueno = await sembrada(porRol.tenantId, "cash_out_owner");
      fondoParaCambio = await sembrada(porRol.tenantId, "cash_in_change_fund");
      await editar(retiroDelDueno, { cashboxAllRoles: false, cashboxRoleIds: [rol.admin] }).expect(
        200,
      );
      await editar(fondoParaCambio, {
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.admin, rol.seller],
      }).expect(200);
      propinas = await crearCategoria({
        name: "Propinas",
        cashboxEnabled: true,
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.admin],
      });

      cajero = await usuarioConRol(app, porRol, "seller", "cashrole-cajero");
      await abrirTurno(cajero, 500, almacen);
      await abrirTurno(porRol.token, 500, almacen);
    });

    it("el Cajero no ve un motivo solo del Administrador, y si lo manda es 422 sin registrar nada", async () => {
      const lista = await listas(cajero);
      expect(codigos(lista.withdrawals)).toEqual([
        "cash_out_safe",
        "cash_out_bank_deposit",
        "cash_out_other",
      ]);
      // «Fondo para cambio» es del Administrador Y del Cajero: lo ve.
      expect(codigos(lista.entries)).toEqual([
        "cash_in_change_fund",
        "cash_in_safe",
        "cash_in_owner",
        "cash_in_other",
      ]);
      expect(lista.payments).toEqual([]);

      const retiro = await retirar(cajero, { categoryId: retiroDelDueno, amount: 10 }).expect(422);
      expect(codigoDe(retiro)).toBe("expenses.category_not_for_cashbox");
      expect(mensaje(retiro)).toBe(
        "Esa categoría no está disponible en la caja. El dueño elige en Compras y gastos › Categorías de gastos cuáles se usan «Desde la caja» y qué roles las ven.",
      );
      const pago = await pagar(cajero, { categoryId: propinas, amount: 10 }).expect(422);
      expect(codigoDe(pago)).toBe("expenses.category_not_for_cashbox");
      // El de otra clase sigue siendo 422 y el que no existe, 404: el orden no cambia.
      await registrarEntrada(cajero, { categoryId: retiroDelDueno, amount: 10 }).expect(422);
      await retirar(cajero, { categoryId: randomUUID(), amount: 10 }).expect(404);

      expect(await totalesDelTurno(cajero)).toMatchObject({ expectedCash: "500", cashOut: "0" });
      const gastos = await prisma.withTenantContext(porRol.tenantId, (tx) =>
        tx.expense.count({ where: { categoryId: propinas } }),
      );
      expect(gastos).toBe(0);
    });

    it("el Administrador sí lo ve y lo usa; el Cajero usa el que comparte con él", async () => {
      const lista = await listas(porRol.token);
      expect(codigos(lista.withdrawals)).toEqual([
        "cash_out_safe",
        "cash_out_bank_deposit",
        "cash_out_owner",
        "cash_out_other",
      ]);
      expect(lista.payments.map((c) => c.name)).toEqual(["Propinas"]);

      const retiro = await retirar(porRol.token, {
        categoryId: retiroDelDueno,
        amount: 50,
      }).expect(201);
      expect(retiro.body).toMatchObject({
        type: "out",
        reason: "owner",
        amount: "50",
        category: { id: retiroDelDueno, name: "Retiro del dueño" },
      });
      const pago = await pagar(porRol.token, { categoryId: propinas, amount: 20 }).expect(201);
      expect(pago.body).toMatchObject({ amount: "20", category: { id: propinas } });
      expect(await totalesDelTurno(porRol.token)).toMatchObject({ expectedCash: "430" });

      const entrada = await registrarEntrada(cajero, {
        categoryId: fondoParaCambio,
        amount: 30,
      }).expect(201);
      expect(entrada.body).toMatchObject({
        type: "in",
        reason: "change_fund",
        category: { id: fondoParaCambio, name: "Fondo para cambio" },
      });
    });

    it("con dos roles lo ve si alguno coincide; con uno que no está en la lista, no", async () => {
      const encargadoYCajero = await usuarioConRoles([rol.manager, rol.seller], "cashrole-doble");
      const soloEncargado = await usuarioConRol(app, porRol, "manager", "cashrole-encargado");

      expect(codigos((await listas(encargadoYCajero)).entries)).toContain("cash_in_change_fund");
      expect(codigos((await listas(soloEncargado)).entries)).not.toContain("cash_in_change_fund");
      // Ninguno de los dos es Administrador: «Retiro del dueño» no está para ellos.
      expect(codigos((await listas(encargadoYCajero)).withdrawals)).not.toContain("cash_out_owner");

      await abrirTurno(encargadoYCajero, 100, almacen);
      await registrarEntrada(encargadoYCajero, {
        categoryId: fondoParaCambio,
        amount: 15,
      }).expect(201);
      await abrirTurno(soloEncargado, 100, almacen);
      const rebote = await registrarEntrada(soloEncargado, {
        categoryId: fondoParaCambio,
        amount: 15,
      }).expect(422);
      expect(codigoDe(rebote)).toBe("expenses.category_not_for_cashbox");
    });

    it("«todos los roles» lo ve cualquiera: lo sembrado y lo nuevo sin decir nada", async () => {
      const hieloParaTodos = await crearCategoria({ name: "Hielo", cashboxEnabled: true });
      const soloEncargado = await usuarioConRol(app, porRol, "manager", "cashrole-todos");
      for (const token of [cajero, porRol.token, soloEncargado]) {
        const lista = await listas(token);
        expect(codigos(lista.withdrawals)).toEqual(
          expect.arrayContaining(["cash_out_safe", "cash_out_bank_deposit", "cash_out_other"]),
        );
        expect(codigos(lista.entries)).toEqual(
          expect.arrayContaining(["cash_in_safe", "cash_in_owner", "cash_in_other"]),
        );
        expect(lista.payments.map((c) => c.id)).toContain(hieloParaTodos);
      }
    });

    it("borrar el único rol de un motivo lo deja sin nadie que lo vea, ni el Administrador", async () => {
      const supervisor = (
        (
          await http()
            .post("/roles")
            .set("Authorization", bearer(porRol.token))
            .send({ name: "Supervisor", permissionCodes: ["pos:sell"] })
            .expect(201)
        ).body as { id: string }
      ).id;
      const delSupervisor = await crearCategoria({
        name: "Retiro del supervisor",
        kind: "cash_out",
        cashboxAllRoles: false,
        cashboxRoleIds: [supervisor],
      });
      await http()
        .delete(`/roles/${supervisor}`)
        .set("Authorization", bearer(porRol.token))
        .expect(204);

      const categoria = await http()
        .get(`/expenses/categories/${delSupervisor}`)
        .set("Authorization", bearer(porRol.token))
        .expect(200);
      expect(categoria.body).toMatchObject({ cashboxAllRoles: false, cashboxRoles: [] });
      for (const token of [cajero, porRol.token]) {
        expect((await listas(token)).withdrawals.map((c) => c.id)).not.toContain(delSupervisor);
      }
      const rebote = await retirar(porRol.token, {
        categoryId: delSupervisor,
        amount: 5,
      }).expect(422);
      expect(codigoDe(rebote)).toBe("expenses.category_not_for_cashbox");

      // Renombrarla no rebota por un grupo de roles que el PATCH no toca, y
      // sigue sin nadie que la vea.
      const renombrada = await editar(delSupervisor, { name: "Retiro del jefe" }).expect(200);
      expect(renombrada.body).toMatchObject({
        name: "Retiro del jefe",
        cashboxAllRoles: false,
        cashboxRoles: [],
      });
    });
  });
});
