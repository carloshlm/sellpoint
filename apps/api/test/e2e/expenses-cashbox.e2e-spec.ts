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
  bearer,
  registerTenant,
  type TenantFixture,
} from "./support/billing-scenario";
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
    await anularPago(sinModulo.token, randomUUID(), { reason: "Duplicado" }).expect(402);
  });

  it("el Viewer, que no vende, recibe 403 al leer y al pagar", async () => {
    const viewer = await usuarioConRol(app, negocio, "viewer", "cashpay-viewer");
    await categorias(viewer).expect(403);
    await pagar(viewer, { categoryId: hielo, amount: 10 }).expect(403);
    await registrarEntrada(viewer, { categoryId: hielo, amount: 10 }).expect(403);
    await anularPago(viewer, randomUUID(), { reason: "Duplicado" }).expect(403);
  });

  it("el Cajero ve las categorías marcadas y paga con 201: el esperado baja y no hay movimiento", async () => {
    const cajero = await usuarioConRol(app, negocio, "seller", "cashpay-cajero");
    await http()
      .post("/pos/session")
      .set("Authorization", bearer(cajero))
      .send({ warehouseId: principal, openingCash: 500 })
      .expect(201);

    const lista = (await categorias(cajero).expect(200)).body as {
      payments: { id: string; name: string }[];
      entries: unknown[];
    };
    expect(Object.keys(lista)).toEqual(["payments", "entries"]);
    expect(lista.payments.map((c) => c.name)).toEqual(["Hielo"]);
    expect(Object.keys(lista.payments[0] ?? {})).toEqual(["id", "code", "name"]);
    expect(lista.entries).toEqual([]);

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
    expect(mensaje(sinLlave)).toContain("llave del pago");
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
    expect(mensaje(sinMarca)).toContain("Se puede pagar desde la caja");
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
});
