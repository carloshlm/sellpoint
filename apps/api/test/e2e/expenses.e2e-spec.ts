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
  bearer,
  registerTenant,
  setTenantMarket,
  type TenantFixture,
} from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-EXP — Gastos de punta a punta.
 *
 * Categorías (F9-EXP-03): el negocio nace con las 18 de fábrica en su idioma;
 * sin el módulo (un Free) hasta leerlas responde 402; Viewer lee y recibe 403
 * al crear; borrar una en uso es 409 y desactivarla la esconde del selector
 * (`isActive=true`).
 */
describe("Gastos (F9-EXP)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let negocio: TenantFixture;
  let sinModulo: TenantFixture;
  let viewerToken: string;

  const api = (token: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set("Authorization", bearer(token)),
    post: (url: string, body: object) =>
      request(app.getHttpServer()).post(url).set("Authorization", bearer(token)).send(body),
    patch: (url: string, body: object) =>
      request(app.getHttpServer()).patch(url).set("Authorization", bearer(token)).send(body),
    delete: (url: string) =>
      request(app.getHttpServer()).delete(url).set("Authorization", bearer(token)),
  });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);

    // El trial Plus trae Gastos incluido (F9-PLANMOD): no hay nada que pactar.
    negocio = await registerTenant(app, "exp");
    await setTenantMarket(prisma, negocio.tenantId, "MX");
    viewerToken = await usuarioConRol(app, negocio, "viewer", "exp-viewer");
    // Un Free NO incluye Gastos (`MODULE_MIN_PLAN.expenses = "basic"`). Free
    // no se CONTRATA por el backoffice (es el estado al que cae quien no
    // paga), así que el plan contratado se fija en la fila y se limpia la
    // caché de entitlements — lo mismo que dejaría un negocio nacido sin trial.
    sinModulo = await registerTenant(app, "exp-free");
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

  /**
   * F9-EXP-05..08 — el gasto por el API: crear pendiente y pagado, listar y
   * buscar, las rutas fijas (`summary`, `accounts`, `export`) que no caen en
   * `:id`, pagar y anular con sus permisos, y el gasto en efectivo ligado al
   * turno abierto.
   */
  describe("gastos (F9-EXP-05..08)", () => {
    let categoriaId: string;
    let almacenId: string;

    beforeAll(async () => {
      const categorias = await api(negocio.token)
        .get("/expenses/categories?query=internet")
        .expect(200);
      categoriaId = ((categorias.body as { rows: { id: string }[] }).rows[0] as { id: string }).id;
      almacenId = (
        await prisma.withTenantContext(negocio.tenantId, (tx) =>
          tx.warehouse.findFirstOrThrow({ select: { id: true } }),
        )
      ).id;
    });

    const gasto = (extra: Record<string, unknown> = {}) => ({
      expenseDate: "2026-09-10",
      categoryId: categoriaId,
      description: "Internet de septiembre",
      amount: 116,
      ...extra,
    });

    it("Viewer lee y recibe 403 al registrar; el Admin registra un pendiente con folio GAS", async () => {
      await api(viewerToken).get("/expenses").expect(200);
      await api(viewerToken).post("/expenses", gasto()).expect(403);

      const creado = await api(negocio.token).post("/expenses", gasto()).expect(201);
      expect(creado.body).toMatchObject({
        folio: "GAS-000001",
        status: "active",
        paymentStatus: "pending",
        paymentMethod: null,
        warehouseId: almacenId,
        categoryName: "Internet",
        total: "116",
      });
      // Un campo desconocido es un error del cliente, no se ignora.
      await api(negocio.token)
        .post("/expenses", gasto({ foo: 1 }))
        .expect(400);
      // Proveedor y beneficiario a la vez rebotan en el DTO.
      await api(negocio.token)
        .post("/expenses", gasto({ beneficiary: "Pepe", supplierId: almacenId }))
        .expect(400);
    });

    /**
     * Carlos (2026-09-13): las dos fechas del gasto, en orden. El «hoy» que
     * manda es el del calendario del NEGOCIO, así que el caso se arma desde
     * él y no desde el reloj del runner.
     */
    it("la fecha del gasto no puede ser de mañana y el vencimiento no puede ser anterior a ella", async () => {
      // La zona sale del negocio, no de una constante: si mañana el harness
      // siembra otra, el test sigue midiendo lo que dice medir.
      const { timezone } = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.tenant.findUniqueOrThrow({
          where: { id: negocio.tenantId },
          select: { timezone: true },
        }),
      );
      const dia = (delta: number): string => {
        const hoy = new Intl.DateTimeFormat("en-CA", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        const d = new Date(`${hoy}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() + delta);
        return d.toISOString().slice(0, 10);
      };

      // Mañana rebota; hoy entra (el límite es inclusivo).
      await api(negocio.token)
        .post("/expenses", gasto({ expenseDate: dia(1) }))
        .expect(422);
      await api(negocio.token)
        .post("/expenses", gasto({ expenseDate: dia(0) }))
        .expect(201);

      // El vencimiento ANTERIOR al gasto rebota; el MISMO día vale.
      await api(negocio.token)
        .post("/expenses", gasto({ expenseDate: "2026-09-10", dueDate: "2026-09-09" }))
        .expect(422);
      const mismoDia = await api(negocio.token)
        .post("/expenses", gasto({ expenseDate: "2026-09-10", dueDate: "2026-09-10" }))
        .expect(201);
      expect(mismoDia.body).toMatchObject({ dueDate: "2026-09-10" });

      // Y al EDITAR se mide la pareja efectiva: mover solo el gasto por
      // delante de un vencimiento ya guardado tiene que rebotar igual.
      const conVence = await api(negocio.token)
        .post("/expenses", gasto({ expenseDate: "2026-09-10", dueDate: "2026-09-12" }))
        .expect(201);
      const id = (conVence.body as { id: string }).id;
      await api(negocio.token).patch(`/expenses/${id}`, { expenseDate: "2026-09-13" }).expect(422);
      await api(negocio.token).patch(`/expenses/${id}`, { dueDate: "2026-09-09" }).expect(422);
      await api(negocio.token).patch(`/expenses/${id}`, { expenseDate: "2026-09-11" }).expect(200);
    });

    it("las rutas fijas van antes de `:id`: summary, accounts y export responden por su nombre", async () => {
      await api(negocio.token)
        .post("/expenses", gasto({ paymentMethod: "transfer", accountRef: "BBVA", amount: 58 }))
        .expect(201);
      const resumen = await api(negocio.token).get("/expenses/summary").expect(200);
      const cuerpo = resumen.body as {
        count: number;
        total: string;
        byCategory: { categoryName: string; total: string }[];
        byPaymentStatus: { pending: string; paid: string };
      };
      expect(cuerpo.count).toBeGreaterThanOrEqual(2);
      expect(cuerpo.byCategory.map((c) => c.categoryName)).toContain("Internet");
      expect(Number(cuerpo.byPaymentStatus.paid)).toBeGreaterThanOrEqual(58);

      const cuentas = await api(negocio.token).get("/expenses/accounts").expect(200);
      expect(cuentas.body).toEqual(["BBVA"]);

      const csv = await api(negocio.token)
        .get("/expenses/export?format=csv&from=2020-01-01&to=2020-01-31")
        .expect(200);
      expect(csv.headers["content-type"]).toContain("text/csv");
      // Cero filas no es un error: la planilla con solo encabezados dice la verdad.
      expect(csv.text).toContain("Folio");
      expect(csv.text.trim().split("\n")).toHaveLength(1);
    });

    it("listar busca por texto y filtra por día del negocio y estado de pago", async () => {
      const lista = await api(negocio.token)
        .get("/expenses?query=internet&paymentStatus=paid&from=2026-09-10&to=2026-09-10")
        .expect(200);
      const filas = (lista.body as { rows: { paymentStatus: string; total: string }[] }).rows;
      expect(filas.length).toBeGreaterThanOrEqual(1);
      expect(filas.every((f) => f.paymentStatus === "paid")).toBe(true);
      await api(negocio.token).get("/expenses?from=2026-09-10&to=2026-09-01").expect(400);
    });

    it("pagar es entero y una sola vez; anular exige :cancel (Viewer 403) y deja de contar en el resumen", async () => {
      const creado = await api(negocio.token)
        .post("/expenses", gasto({ amount: 232 }))
        .expect(201);
      const id = (creado.body as { id: string }).id;
      const pagado = await api(negocio.token)
        .post(`/expenses/${id}/pay`, { paymentMethod: "card" })
        .expect(200);
      expect(pagado.body).toMatchObject({ paymentStatus: "paid", paymentMethod: "card" });
      await api(negocio.token).post(`/expenses/${id}/pay`, { paymentMethod: "card" }).expect(409);
      // Pagado: el monto ya no se toca; las notas sí.
      await api(negocio.token).patch(`/expenses/${id}`, { amount: 100 }).expect(409);
      await api(negocio.token).patch(`/expenses/${id}`, { notes: "ok" }).expect(200);

      const antes = await api(negocio.token).get("/expenses/summary").expect(200);
      await api(viewerToken).post(`/expenses/${id}/cancel`, { reason: "duplicado" }).expect(403);
      await api(negocio.token).post(`/expenses/${id}/cancel`, { reason: "no" }).expect(400);
      const anulado = await api(negocio.token)
        .post(`/expenses/${id}/cancel`, { reason: "duplicado" })
        .expect(200);
      expect(anulado.body).toMatchObject({ status: "canceled", cancelReason: "duplicado" });
      await api(negocio.token).post(`/expenses/${id}/cancel`, { reason: "otra" }).expect(409);
      const despues = await api(negocio.token).get("/expenses/summary").expect(200);
      expect(Number((despues.body as { total: string }).total)).toBe(
        Number((antes.body as { total: string }).total) - 232,
      );
    });

    /**
     * F9-EXP-09 — el arqueo: vender 150 en efectivo y pagar 50 del cajón deja
     * `totals.cash 150` (las ventas no cambian), `cashExpenses 50` y
     * `expectedCash 100`; cerrar declarando 100 cuadra en cero y persiste el
     * calculado ya neteado. Anular el gasto antes de cerrar devuelve el esperado.
     */
    it("el cierre resta del efectivo esperado los gastos pagados del cajón", async () => {
      const cajero = await usuarioConRol(app, negocio, "manager", "exp-cajero");
      const turno = await request(app.getHttpServer())
        .post("/pos/session")
        .set("Authorization", bearer(cajero))
        .send({ warehouseId: almacenId })
        .expect(201);
      const sesionId = (turno.body as { id: string }).id;
      // Una venta en efectivo por el camino real: producto con existencias.
      const { productoId } = await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const producto = await tx.product.create({
          data: { tenantId: negocio.tenantId, sku: `EXP-${Date.now()}`, name: "Paracetamol" },
        });
        await tx.productPresentation.create({
          data: {
            tenantId: negocio.tenantId,
            productId: producto.id,
            name: "Pieza",
            factor: "1",
            price: "15.00",
            isDefaultSale: true,
            allowFractionalInput: false,
          },
        });
        await tx.stockByWarehouse.create({
          data: {
            tenantId: negocio.tenantId,
            productId: producto.id,
            warehouseId: almacenId,
            quantity: 100,
          },
        });
        return { productoId: producto.id };
      });
      await request(app.getHttpServer())
        .post("/pos/sales")
        .set("Authorization", bearer(cajero))
        .send({ paymentMethod: "cash", lines: [{ productId: productoId, quantity: 10 }] })
        .expect(201);
      const gastoDelCajon = await api(negocio.token)
        .post(
          "/expenses",
          gasto({
            paymentMethod: "cash",
            cashboxSessionId: sesionId,
            amount: 50,
            warehouseId: almacenId,
          }),
        )
        .expect(201);

      const arqueo = await request(app.getHttpServer())
        .get("/pos/session/totals")
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect(arqueo.body).toMatchObject({
        cashExpenses: { total: "50", count: 1 },
        expectedCash: "100",
      });
      expect(
        (arqueo.body as { totals: { method: string; total: string }[] }).totals.find(
          (t) => t.method === "cash",
        )?.total,
      ).toBe("150");

      // Anular el gasto antes de cerrar: el esperado vuelve a las ventas.
      await api(negocio.token)
        .post(`/expenses/${(gastoDelCajon.body as { id: string }).id}/cancel`, { reason: "error" })
        .expect(200);
      const sinGasto = await request(app.getHttpServer())
        .get("/pos/session/totals")
        .set("Authorization", bearer(cajero))
        .expect(200);
      expect((sinGasto.body as { expectedCash: string }).expectedCash).toBe("150");

      // Otro gasto de 50 y el cierre declarando 100: cuadra en cero.
      await api(negocio.token)
        .post(
          "/expenses",
          gasto({
            paymentMethod: "cash",
            cashboxSessionId: sesionId,
            amount: 50,
            warehouseId: almacenId,
          }),
        )
        .expect(201);
      const cierre = await request(app.getHttpServer())
        .post("/pos/session/close")
        .set("Authorization", bearer(cajero))
        .send({ declaredCash: 100 })
        .expect(200);
      expect(cierre.body).toMatchObject({
        session: { calculatedCash: "100", declaredCash: "100", cashDifference: "0" },
        cashExpenses: { total: "50", count: 1 },
        expectedCash: "100",
      });

      // Y el reporte de cierres lo cuenta igual que el papel.
      const reporte = await request(app.getHttpServer())
        .get(`/reports/shifts/${sesionId}`)
        .set("Authorization", bearer(negocio.token))
        .expect(200);
      expect(reporte.body).toMatchObject({
        cashExpenses: { total: "50", count: 1 },
        calculatedCash: "100",
      });
    });

    /**
     * Carlos (2026-11-01): cargar un gasto al turno de OTRO cajero es tarea de
     * quien supervisa la caja —«Ver reportes», como el Encargado y el
     * Administrador—. La pantalla ya escondía los turnos ajenos sin ese
     * permiso; ahora también el servidor lo exige, al registrar y al pagar. Y
     * el arqueo del cajero detalla cada gasto que salió de su cajón, con quién
     * lo registró: si alguien le carga uno, lo reconoce al cerrar.
     */
    it("el turno de otro solo con «Ver reportes», y el arqueo detalla cada gasto con quién lo registró", async () => {
      await api(negocio.token)
        .post("/roles", {
          name: "Gastos sin reportes",
          permissionCodes: ["pos:sell", "expenses:read", "expenses:manage"],
        })
        .expect(201);
      const sinReportes = await usuarioConRol(
        app,
        negocio,
        { nombre: "Gastos sin reportes" },
        "exp-sinrep",
      );
      const cajero = await usuarioConRol(app, negocio, "manager", "exp-ajeno");
      const abrirTurno = async (token: string) => {
        const res = await request(app.getHttpServer())
          .post("/pos/session")
          .set("Authorization", bearer(token))
          .send({ warehouseId: almacenId })
          .expect(201);
        return (res.body as { id: string }).id;
      };
      const turnoAjeno = await abrirTurno(cajero);
      const turnoPropio = await abrirTurno(sinReportes);
      const delCajon = (sesionId: string, extra: Record<string, unknown> = {}) =>
        gasto({
          paymentMethod: "cash",
          cashboxSessionId: sesionId,
          warehouseId: almacenId,
          amount: 30,
          ...extra,
        });

      const ajeno = await api(sinReportes).post("/expenses", delCajon(turnoAjeno)).expect(403);
      expect(ajeno.body).toMatchObject({ code: "expenses.session_not_own" });
      await api(sinReportes).post("/expenses", delCajon(turnoPropio)).expect(201);

      // Pagar del cajón ajeno un gasto pendiente: la misma regla.
      const pendiente = await api(sinReportes)
        .post("/expenses", gasto({ warehouseId: almacenId }))
        .expect(201);
      const pago = await api(sinReportes)
        .post(`/expenses/${(pendiente.body as { id: string }).id}/pay`, {
          paymentMethod: "cash",
          cashboxSessionId: turnoAjeno,
        })
        .expect(403);
      expect(pago.body).toMatchObject({ code: "expenses.session_not_own" });

      // El Administrador sí: supervisa la caja.
      const delAdmin = await api(negocio.token)
        .post("/expenses", delCajon(turnoAjeno, { description: "Garrafón de agua" }))
        .expect(201);

      const arqueo = await request(app.getHttpServer())
        .get("/pos/session/totals")
        .set("Authorization", bearer(cajero))
        .expect(200);
      const creado = delAdmin.body as { id: string; folio: string };
      expect((arqueo.body as { cashExpenses: unknown }).cashExpenses).toEqual({
        total: "30",
        count: 1,
        items: [
          {
            id: creado.id,
            folio: creado.folio,
            description: "Garrafón de agua",
            total: "30",
            createdBy: { id: negocio.userId, name: "Ana Pérez" },
            // F10-CASHREASON-07: con su categoría.
            category: { id: categoriaId, name: "Internet" },
          },
        ],
      });
    });

    it("un gasto en efectivo sale del turno abierto; cerrado o de otro cajero no", async () => {
      const turno = await request(app.getHttpServer())
        .post("/pos/session")
        .set("Authorization", bearer(negocio.token))
        .send({})
        .expect(201);
      const sesionId = (turno.body as { id: string }).id;
      const ligado = await api(negocio.token)
        .post("/expenses", gasto({ paymentMethod: "cash", cashboxSessionId: sesionId, amount: 50 }))
        .expect(201);
      expect(ligado.body).toMatchObject({ paymentStatus: "paid", cashboxSessionId: sesionId });
      // Con tarjeta no hay cajón del que salir.
      await api(negocio.token)
        .post("/expenses", gasto({ paymentMethod: "card", cashboxSessionId: sesionId }))
        .expect(400);
      await request(app.getHttpServer())
        .post("/pos/session/close")
        .set("Authorization", bearer(negocio.token))
        .send({ declaredCash: 0 })
        .expect(200);
      await api(negocio.token)
        .post("/expenses", gasto({ paymentMethod: "cash", cashboxSessionId: sesionId }))
        .expect(409);
      // Y el gasto de un turno CERRADO ya no se anula: libro cerrado.
      await api(negocio.token)
        .post(`/expenses/${(ligado.body as { id: string }).id}/cancel`, { reason: "tarde" })
        .expect(409);
    });

    /**
     * F10-MANFIX-04 — antes solo el almacén ASIGNADO podía dar de alta un
     * gasto: quien no lo tenía se topaba con `warehouse_required` sin ninguna
     * forma de decir "desde acá". El DTO ya aceptaba `warehouseId` explícito
     * (lo dice el comentario de `almacenAsignado`); lo que faltaba era la
     * cobertura y el selector del front.
     */
    it("sin sucursal asignada, el alta pide warehouseId; con él explícito, se destraba", async () => {
      const sinAlmacen = await usuarioConRol(app, negocio, "manager", "exp-sinalmacen");
      await api(sinAlmacen).post("/expenses", gasto()).expect(422);

      const creado = await api(sinAlmacen)
        .post("/expenses", gasto({ warehouseId: almacenId }))
        .expect(201);
      expect(creado.body).toMatchObject({ warehouseId: almacenId });
    });
  });

  describe("categorías (F9-EXP-03)", () => {
    it("sin el módulo, hasta leer las categorías responde 402", async () => {
      await api(sinModulo.token).get("/expenses/categories").expect(402);
      await api(sinModulo.token).post("/expenses/categories", { name: "X" }).expect(402);
    });

    it("el negocio nace con las 18 de fábrica, en su idioma, listadas por NOMBRE", async () => {
      const res = await api(negocio.token).get("/expenses/categories").expect(200);
      const filas = (res.body as { rows: { code: string; name: string; sortOrder: number }[] })
        .rows;
      expect(filas).toHaveLength(18);
      // Carlos (2026-09-12): alfabético por nombre, ya no por el orden de
      // siembra — con 18 de fábrica más las propias, ese orden no ayuda a
      // encontrar nada. `sortOrder` sigue sembrado (Renta = 0) pero no manda.
      expect(filas.map((f) => f.name)).toEqual([...filas.map((f) => f.name)].sort());
      expect(filas[0]).toMatchObject({ code: "water", name: "Agua" });
      expect(filas.find((f) => f.code === "rent")).toMatchObject({ name: "Renta", sortOrder: 0 });
    });

    it("Viewer lee y recibe 403 al crear; el Admin crea con código derivado del nombre", async () => {
      await api(viewerToken).get("/expenses/categories").expect(200);
      await api(viewerToken).post("/expenses/categories", { name: "Mensajería" }).expect(403);

      const creada = await api(negocio.token)
        .post("/expenses/categories", { name: "Mensajería" })
        .expect(201);
      expect(creada.body).toMatchObject({ code: "mensajeria", name: "Mensajería", sortOrder: 180 });
      await api(negocio.token).post("/expenses/categories", { name: "Mensajería" }).expect(409);
    });

    it("borrar una categoría con gastos es 409; desactivarla la esconde del selector", async () => {
      const lista = await api(negocio.token).get("/expenses/categories?query=rent").expect(200);
      const renta = (lista.body as { rows: { id: string }[] }).rows[0] as { id: string };
      // Un gasto que la nombra, directo en la tabla (el API de gastos llega en F9-EXP-07).
      await prisma.withTenantContext(negocio.tenantId, async (tx) => {
        const almacen = await tx.warehouse.findFirstOrThrow({ select: { id: true } });
        await tx.expense.create({
          data: {
            tenantId: negocio.tenantId,
            folio: "GAS-999999",
            warehouseId: almacen.id,
            expenseDate: new Date("2026-09-10"),
            categoryId: renta.id,
            description: "Renta de septiembre",
            amount: 100,
            total: 100,
            taxMode: "included",
            createdBy: negocio.userId,
          },
        });
      });
      const rebote = await api(negocio.token)
        .delete(`/expenses/categories/${renta.id}`)
        .expect(409);
      expect((rebote.body as { message: string }).message).toContain("desactivarla");

      await api(negocio.token)
        .patch(`/expenses/categories/${renta.id}`, { isActive: false })
        .expect(200);
      const activas = await api(negocio.token)
        .get("/expenses/categories?isActive=true")
        .expect(200);
      expect(
        (activas.body as { rows: { code: string }[] }).rows.some((c) => c.code === "rent"),
      ).toBe(false);
    });

    /**
     * F10-CASHREASON-01 — dos clases en un solo catálogo. Sin `kind`, la lista
     * y todo lo de Gastos siguen viendo solo las de gasto; la clase se elige al
     * crear y no cambia; una de entrada siempre lleva la marca de la caja.
     */
    it("las de entrada de efectivo viven aparte: se listan con ?kind=cash_in y no sirven para un gasto", async () => {
      type Fila = { id: string; kind: string; cashboxEnabled: boolean };
      const entrada = await api(negocio.token)
        .post("/expenses/categories", { name: "Abono de un cliente", kind: "cash_in" })
        .expect(201);
      const abono = entrada.body as Fila;
      expect(abono).toMatchObject({ kind: "cash_in", cashboxEnabled: true });

      const deGasto = await api(negocio.token).get("/expenses/categories").expect(200);
      const filasGasto = (deGasto.body as { rows: Fila[] }).rows;
      expect(filasGasto.every((f) => f.kind === "expense")).toBe(true);
      expect(filasGasto.some((f) => f.id === abono.id)).toBe(false);
      expect(filasGasto[0]).toHaveProperty("cashboxEnabled", false);
      const deEntrada = await api(negocio.token)
        .get("/expenses/categories?kind=cash_in")
        .expect(200);
      expect((deEntrada.body as { rows: Fila[] }).rows.map((f) => f.id)).toEqual([abono.id]);
      await api(negocio.token).get("/expenses/categories?kind=income").expect(400);

      // La clase no cambia, y una de entrada no se desmarca.
      await api(negocio.token)
        .patch(`/expenses/categories/${abono.id}`, { kind: "expense" })
        .expect(400);
      const desmarcar = await api(negocio.token)
        .patch(`/expenses/categories/${abono.id}`, { cashboxEnabled: false })
        .expect(422);
      expect((desmarcar.body as { message: string }).message).toContain("siempre");

      // Una de gasto se marca y se desmarca.
      const hielo = await api(negocio.token)
        .post("/expenses/categories", { name: "Hielo", cashboxEnabled: true })
        .expect(201);
      expect(hielo.body).toMatchObject({ kind: "expense", cashboxEnabled: true });
      const desmarcada = await api(negocio.token)
        .patch(`/expenses/categories/${(hielo.body as Fila).id}`, { cashboxEnabled: false })
        .expect(200);
      expect(desmarcada.body).toMatchObject({ cashboxEnabled: false });

      // Un gasto con la de entrada rebota con su mensaje.
      const gasto = await api(negocio.token)
        .post("/expenses", {
          expenseDate: "2026-09-10",
          categoryId: abono.id,
          description: "No es un gasto",
          amount: 50,
        })
        .expect(422);
      expect((gasto.body as { message: string }).message).toContain("entradas de efectivo");
    });
  });
});
