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

    /**
     * F10-CASHCAT-01 — el negocio también nace con los ocho motivos fijos de
     * la caja, como categorías de entrada y de retiro: activos, con «Desde la
     * caja» y en su idioma. La lista de gasto no los ve.
     */
    it("el negocio nace con los 8 motivos de efectivo: 4 de entrada y 4 de retiro, activos y de la caja", async () => {
      type Fila = {
        code: string;
        name: string;
        kind: string;
        isActive: boolean;
        cashboxEnabled: boolean;
      };
      const deClase = async (kind: string) =>
        (
          (await api(negocio.token).get(`/expenses/categories?kind=${kind}`).expect(200)).body as {
            rows: Fila[];
          }
        ).rows.filter((f) => f.code.startsWith("cash_"));
      const entradas = await deClase("cash_in");
      expect(entradas.map((f) => [f.code, f.name])).toEqual([
        ["cash_in_owner", "Aportación del dueño"],
        ["cash_in_safe", "De la caja fuerte"],
        ["cash_in_change_fund", "Fondo para cambio"],
        ["cash_in_other", "Otro"],
      ]);
      const retiros = await deClase("cash_out");
      expect(retiros.map((f) => [f.code, f.name])).toEqual([
        ["cash_out_safe", "A la caja fuerte"],
        ["cash_out_bank_deposit", "Depósito al banco"],
        ["cash_out_other", "Otro"],
        ["cash_out_owner", "Retiro del dueño"],
      ]);
      for (const fila of [...entradas, ...retiros]) {
        expect(fila).toMatchObject({ isActive: true, cashboxEnabled: true });
      }
      expect(entradas.every((f) => f.kind === "cash_in")).toBe(true);
      expect(retiros.every((f) => f.kind === "cash_out")).toBe(true);
      const deGasto = (
        (await api(negocio.token).get("/expenses/categories").expect(200)).body as { rows: Fila[] }
      ).rows;
      expect(deGasto.some((f) => f.code.startsWith("cash_"))).toBe(false);
    });

    it("un negocio en inglés recibe los motivos de efectivo en inglés", async () => {
      const enIngles = await registerTenant(app, "exp-cashcat-en", { locale: "en" });
      const res = await api(enIngles.token).get("/expenses/categories?kind=cash_out").expect(200);
      expect((res.body as { rows: { name: string }[] }).rows.map((f) => f.name)).toEqual([
        "Bank deposit",
        "Other",
        "Owner withdrawal",
        "To the safe",
      ]);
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
     * F10-CASHREASON-01 — clases en un solo catálogo. Sin `kind`, la lista y
     * todo lo de Gastos siguen viendo solo las de gasto; la clase se elige al
     * crear y no cambia. F10-CASHCAT-01: una de entrada nace con «Desde la
     * caja» y se puede desmarcar.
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
      const filasEntrada = (deEntrada.body as { rows: Fila[] }).rows;
      expect(filasEntrada.some((f) => f.id === abono.id)).toBe(true);
      expect(filasEntrada.every((f) => f.kind === "cash_in")).toBe(true);
      await api(negocio.token).get("/expenses/categories?kind=income").expect(400);

      // La clase no cambia; la marca de una de entrada se quita y se pone.
      await api(negocio.token)
        .patch(`/expenses/categories/${abono.id}`, { kind: "expense" })
        .expect(400);
      const desmarcar = await api(negocio.token)
        .patch(`/expenses/categories/${abono.id}`, { cashboxEnabled: false })
        .expect(200);
      expect(desmarcar.body).toMatchObject({ kind: "cash_in", cashboxEnabled: false });
      const remarcar = await api(negocio.token)
        .patch(`/expenses/categories/${abono.id}`, { cashboxEnabled: true })
        .expect(200);
      expect(remarcar.body).toMatchObject({ kind: "cash_in", cashboxEnabled: true });
      const sinMarca = await api(negocio.token)
        .post("/expenses/categories", {
          name: "Préstamo de un socio",
          kind: "cash_in",
          cashboxEnabled: false,
        })
        .expect(201);
      expect(sinMarca.body).toMatchObject({ kind: "cash_in", cashboxEnabled: false });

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
      expect((gasto.body as { message: string }).message).toContain("de efectivo, no de gastos");
    });

    /**
     * F10-CASHCAT-01 — la tercera clase: de retiro de efectivo (un traslado,
     * no un gasto). Nace con «Desde la caja», se desmarca, vive en su propia
     * lista y un gasto no la puede usar.
     */
    it("las de retiro de efectivo: se crean con kind=cash_out, nacen de la caja y no sirven para un gasto", async () => {
      type Fila = { id: string; kind: string; cashboxEnabled: boolean };
      const tanda = (
        await api(negocio.token)
          .post("/expenses/categories", { name: "Pago de la tanda", kind: "cash_out" })
          .expect(201)
      ).body as Fila;
      expect(tanda).toMatchObject({ kind: "cash_out", cashboxEnabled: true });
      const sinMarca = await api(negocio.token)
        .post("/expenses/categories", {
          name: "Propina del mesero",
          kind: "cash_out",
          cashboxEnabled: false,
        })
        .expect(201);
      expect(sinMarca.body).toMatchObject({ kind: "cash_out", cashboxEnabled: false });

      const desmarcada = await api(negocio.token)
        .patch(`/expenses/categories/${tanda.id}`, { cashboxEnabled: false })
        .expect(200);
      expect(desmarcada.body).toMatchObject({ kind: "cash_out", cashboxEnabled: false });
      await api(negocio.token)
        .patch(`/expenses/categories/${tanda.id}`, { kind: "cash_in" })
        .expect(400);

      const deRetiro = (
        (await api(negocio.token).get("/expenses/categories?kind=cash_out").expect(200)).body as {
          rows: Fila[];
        }
      ).rows;
      expect(deRetiro.some((f) => f.id === tanda.id)).toBe(true);
      expect(deRetiro.every((f) => f.kind === "cash_out")).toBe(true);
      const deGasto = (
        (await api(negocio.token).get("/expenses/categories").expect(200)).body as { rows: Fila[] }
      ).rows;
      expect(deGasto.some((f) => f.id === tanda.id)).toBe(false);

      const gasto = await api(negocio.token)
        .post("/expenses", {
          expenseDate: "2026-09-10",
          categoryId: tanda.id,
          description: "No es un gasto",
          amount: 50,
        })
        .expect(422);
      expect((gasto.body as { code: string }).code).toBe("expenses.category_wrong_kind");
      expect((gasto.body as { message: string }).message).toBe(
        "Esa categoría es de entradas o de retiros de efectivo, no de gastos. Elige una categoría de gasto.",
      );
    });
  });

  /**
   * F10-CASHCAT-02 — quién ve cada motivo en la caja: el contrato de las
   * categorías. Cada fila dice si la ven todos los roles (`cashboxAllRoles`) o
   * cuáles (`cashboxRoles`, por nombre); `GET /expenses/categories/roles` da
   * los roles del negocio para elegir; el alta y la edición validan el estado
   * RESULTANTE y la bitácora guarda el antes y el después.
   */
  describe("los roles de cada categoría en la caja (F10-CASHCAT-02)", () => {
    type Rol = { id: string; name: string };
    type Fila = {
      id: string;
      name: string;
      cashboxAllRoles: boolean;
      cashboxRoles: Rol[];
    };
    let rol: Record<"admin" | "manager" | "seller" | "viewer", string>;
    let rolAjeno: string;

    const crear = (body: Record<string, unknown>) =>
      api(negocio.token).post("/expenses/categories", body);
    const editar = (id: string, body: Record<string, unknown>) =>
      api(negocio.token).patch(`/expenses/categories/${id}`, body);
    const leer = async (id: string) =>
      (await api(negocio.token).get(`/expenses/categories/${id}`).expect(200)).body as Fila;
    const codigo = (res: { body: unknown }) => (res.body as { code: string }).code;
    const mensaje = (res: { body: unknown }) => (res.body as { message: string }).message;
    /** Las filas de roles guardadas, directo en la tabla: lo que la respuesta no muestra. */
    const guardados = async (categoryId: string) =>
      (
        await prisma.withTenantContext(negocio.tenantId, (tx) =>
          tx.expenseCategoryRole.findMany({ where: { categoryId }, select: { roleId: true } }),
        )
      )
        .map((f) => f.roleId)
        .sort();
    const bitacora = (action: string, resourceId: string) =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findFirstOrThrow({
          where: { action, resourceId },
          orderBy: { createdAt: "desc" },
          select: { before: true, after: true },
        }),
      );

    beforeAll(async () => {
      const roles = (await api(negocio.token).get("/roles").expect(200)).body as {
        id: string;
        systemKey: string | null;
      }[];
      rol = Object.fromEntries(
        roles.filter((r) => r.systemKey !== null).map((r) => [r.systemKey, r.id]),
      ) as typeof rol;
      const ajenos = (await api(sinModulo.token).get("/roles").expect(200)).body as Rol[];
      rolAjeno = (ajenos[0] as Rol).id;
    });

    it("cada fila trae cashboxAllRoles y cashboxRoles al final; lo existente lo ven todos los roles", async () => {
      const filas = (
        (await api(negocio.token).get("/expenses/categories?kind=cash_out").expect(200)).body as {
          rows: Fila[];
        }
      ).rows;
      expect(filas.length).toBeGreaterThan(0);
      for (const fila of filas) {
        // F10-CASHCAT-03: detrás van `affectsProfit` y `canAffectProfit`.
        expect(Object.keys(fila).slice(-6, -2)).toEqual([
          "kind",
          "cashboxEnabled",
          "cashboxAllRoles",
          "cashboxRoles",
        ]);
        expect(fila).toMatchObject({ cashboxAllRoles: true, cashboxRoles: [] });
      }
      // Una nueva sin decir nada, también: lo de siempre.
      const nueva = (await crear({ name: "Hielo para la caja" }).expect(201)).body as Fila;
      expect(nueva).toMatchObject({ cashboxAllRoles: true, cashboxRoles: [] });
      expect(await leer(nueva.id)).toMatchObject({ cashboxAllRoles: true, cashboxRoles: [] });
    });

    it("GET /expenses/categories/roles da los roles del negocio por nombre; sin expenses:manage, 403", async () => {
      const res = await api(negocio.token).get("/expenses/categories/roles").expect(200);
      const roles = res.body as Rol[];
      expect(roles.map((r) => Object.keys(r))).toEqual(roles.map(() => ["id", "name"]));
      // Por nombre, y los MISMOS que `GET /roles` (otros casos de este archivo
      // agregan roles propios al negocio: no se fija la lista exacta).
      const nombres = roles.map((r) => r.name);
      expect(nombres).toEqual([...nombres].sort());
      expect(nombres).toEqual(
        expect.arrayContaining(["Administrador", "Cajero", "Consulta", "Encargado"]),
      );
      const deRoles = (await api(negocio.token).get("/roles").expect(200)).body as Rol[];
      expect(roles.map((r) => r.id).sort()).toEqual(deRoles.map((r) => r.id).sort());
      expect(roles.find((r) => r.name === "Cajero")?.id).toBe(rol.seller);
      expect(roles.some((r) => r.id === rolAjeno)).toBe(false);
      // Viewer lee categorías pero no las administra.
      await api(viewerToken).get("/expenses/categories/roles").expect(403);
      await api(sinModulo.token).get("/expenses/categories/roles").expect(402);
    });

    it("el alta restringida guarda sus roles, los devuelve por nombre y queda en la bitácora", async () => {
      const alta = await crear({
        name: "Retiro del socio",
        kind: "cash_out",
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.seller, rol.admin],
      }).expect(201);
      const creada = alta.body as Fila;
      expect(creada).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoles: [
          { id: rol.admin, name: "Administrador" },
          { id: rol.seller, name: "Cajero" },
        ],
      });
      expect(await leer(creada.id)).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoles: [
          { id: rol.admin, name: "Administrador" },
          { id: rol.seller, name: "Cajero" },
        ],
      });
      expect(await guardados(creada.id)).toEqual([rol.admin, rol.seller].sort());
      const { after } = await bitacora("expenses.category.create", creada.id);
      expect(after).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.admin, rol.seller].sort(),
      });
    });

    it("el alta valida el estado resultante: 422 sin roles, 400 con roles para todos, 422 con un rol ajeno", async () => {
      const sinRoles = await crear({
        name: "Sin roles",
        kind: "cash_out",
        cashboxAllRoles: false,
      }).expect(422);
      expect(codigo(sinRoles)).toBe("expenses.category_roles_required");
      expect(mensaje(sinRoles)).toBe(
        "Elige al menos un rol que vea esta categoría en la caja, o déjala para todos los roles.",
      );
      await crear({
        name: "Sin roles",
        kind: "cash_out",
        cashboxAllRoles: false,
        cashboxRoleIds: [],
      }).expect(422);
      // Roles con «todos» (dicho u omitido): 400, no se ignoran en silencio.
      await crear({ name: "Sin roles", kind: "cash_out", cashboxRoleIds: [rol.admin] }).expect(400);
      await crear({
        name: "Sin roles",
        kind: "cash_out",
        cashboxAllRoles: true,
        cashboxRoleIds: [rol.admin],
      }).expect(400);
      const ajeno = await crear({
        name: "Sin roles",
        kind: "cash_out",
        cashboxAllRoles: false,
        cashboxRoleIds: [rolAjeno],
      }).expect(422);
      expect(codigo(ajeno)).toBe("expenses.category_role_invalid");
      expect(mensaje(ajeno)).toBe(
        "Uno de los roles elegidos ya no existe en tu negocio. Recarga la página y vuelve a elegir.",
      );
      // Repetidos, no uuid o más de 50: el cuerpo es inválido.
      for (const cashboxRoleIds of [
        [rol.admin, rol.admin],
        ["no-es-uuid"],
        Array.from({ length: 51 }, () => randomUUID()),
      ]) {
        await crear({
          name: "Sin roles",
          kind: "cash_out",
          cashboxAllRoles: false,
          cashboxRoleIds,
        }).expect(400);
      }
      // Ningún rechazo dejó la categoría a medias.
      const lista = (
        (
          await api(negocio.token)
            .get("/expenses/categories?kind=cash_out&query=Sin%20roles")
            .expect(200)
        ).body as { rows: Fila[] }
      ).rows;
      expect(lista).toEqual([]);
    });

    it("la edición: restringe, reemplaza la lista, «todos» la borra y lo que rebota no cambia nada", async () => {
      const id = (
        (await crear({ name: "Fondo del socio", kind: "cash_in" }).expect(201)).body as Fila
      ).id;

      // Restringir sin roles: 422, y sigue para todos.
      const sinRoles = await editar(id, { cashboxAllRoles: false }).expect(422);
      expect(codigo(sinRoles)).toBe("expenses.category_roles_required");
      expect(await leer(id)).toMatchObject({ cashboxAllRoles: true, cashboxRoles: [] });
      // Roles sin restringir (la marca resultante sigue en «todos»): 400.
      await editar(id, { cashboxRoleIds: [rol.admin] }).expect(400);
      await editar(id, { cashboxAllRoles: true, cashboxRoleIds: [rol.admin] }).expect(400);
      expect(await guardados(id)).toEqual([]);

      const restringida = await editar(id, {
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.seller, rol.admin],
      }).expect(200);
      expect(restringida.body).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoles: [
          { id: rol.admin, name: "Administrador" },
          { id: rol.seller, name: "Cajero" },
        ],
      });
      let registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({ cashboxAllRoles: true, cashboxRoleIds: [] });
      expect(registro.after).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.admin, rol.seller].sort(),
      });

      // `cashboxRoleIds` solo, ya restringida: reemplaza la lista completa.
      const reemplazo = await editar(id, { cashboxRoleIds: [rol.manager] }).expect(200);
      expect(reemplazo.body).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoles: [{ id: rol.manager, name: "Encargado" }],
      });
      expect(await guardados(id)).toEqual([rol.manager]);
      registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.admin, rol.seller].sort(),
      });
      expect(registro.after).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.manager],
      });

      // Vaciar la lista o mandar un rol ajeno rebota y deja todo como estaba.
      const vacia = await editar(id, { cashboxRoleIds: [] }).expect(422);
      expect(codigo(vacia)).toBe("expenses.category_roles_required");
      const ajeno = await editar(id, { cashboxRoleIds: [rolAjeno] }).expect(422);
      expect(codigo(ajeno)).toBe("expenses.category_role_invalid");
      await editar(id, { name: "Otro nombre", cashboxRoleIds: [rol.admin, rol.admin] }).expect(400);
      expect(await guardados(id)).toEqual([rol.manager]);
      expect(await leer(id)).toMatchObject({ name: "Fondo del socio", cashboxAllRoles: false });

      // Cambiar otra cosa no toca los roles.
      const renombrada = await editar(id, { name: "Fondo de la socia" }).expect(200);
      expect(renombrada.body).toMatchObject({
        name: "Fondo de la socia",
        cashboxAllRoles: false,
        cashboxRoles: [{ id: rol.manager, name: "Encargado" }],
      });

      // «Todos los roles» borra la lista.
      const todos = await editar(id, { cashboxAllRoles: true }).expect(200);
      expect(todos.body).toMatchObject({ cashboxAllRoles: true, cashboxRoles: [] });
      expect(await guardados(id)).toEqual([]);
      registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({
        cashboxAllRoles: false,
        cashboxRoleIds: [rol.manager],
      });
      expect(registro.after).toMatchObject({ cashboxAllRoles: true, cashboxRoleIds: [] });
    });

    it("el rol no cambia los listados de Gastos: una restringida sigue en su lista y en un gasto", async () => {
      const restringida = (
        await crear({
          name: "Propinas del turno",
          cashboxEnabled: true,
          cashboxAllRoles: false,
          cashboxRoleIds: [rol.admin],
        }).expect(201)
      ).body as Fila;
      const lista = (
        (await api(viewerToken).get("/expenses/categories?query=Propinas").expect(200)).body as {
          rows: Fila[];
        }
      ).rows;
      expect(lista.map((f) => f.id)).toEqual([restringida.id]);
      const almacen = await prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.warehouse.findFirstOrThrow({ select: { id: true } }),
      );
      await api(negocio.token)
        .post("/expenses", {
          expenseDate: "2026-09-10",
          warehouseId: almacen.id,
          categoryId: restringida.id,
          description: "Propinas de septiembre",
          amount: 50,
        })
        .expect(201);
    });
  });

  /**
   * F10-CASHCAT-03 — «Afecta la utilidad» en el contrato de las categorías.
   * Cada fila dice si cuenta en la utilidad neta (`affectsProfit`) y si se
   * puede marcar (`canAffectProfit`: solo las de entrada o de retiro propias y
   * «Otro»). Una de gasto marcada es 422 (los gastos siempre cuentan); un
   * traslado sembrado marcado también (nunca cuenta); `false` se acepta en
   * todas. La bitácora guarda el antes y el después. El cajero no ve la marca.
   */
  describe("«Afecta la utilidad» en las categorías (F10-CASHCAT-03)", () => {
    type Fila = {
      id: string;
      code: string;
      name: string;
      kind: string;
      affectsProfit: boolean;
      canAffectProfit: boolean;
    };
    const crear = (body: Record<string, unknown>) =>
      api(negocio.token).post("/expenses/categories", body);
    const editar = (id: string, body: Record<string, unknown>) =>
      api(negocio.token).patch(`/expenses/categories/${id}`, body);
    const leer = async (id: string) =>
      (await api(negocio.token).get(`/expenses/categories/${id}`).expect(200)).body as Fila;
    const deClase = async (kind: string) =>
      (
        (await api(negocio.token).get(`/expenses/categories?kind=${kind}&pageSize=100`).expect(200))
          .body as { rows: Fila[] }
      ).rows;
    const sembrada = async (code: string) => {
      const fila = [...(await deClase("cash_in")), ...(await deClase("cash_out"))].find(
        (f) => f.code === code,
      );
      if (fila === undefined) throw new Error(`falta la sembrada ${code}`);
      return fila;
    };
    const codigo = (res: { body: unknown }) => (res.body as { code: string }).code;
    const mensaje = (res: { body: unknown }) => (res.body as { message: string }).message;
    const bitacora = (action: string, resourceId: string) =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.auditLog.findFirstOrThrow({
          where: { action, resourceId },
          orderBy: { createdAt: "desc" },
          select: { before: true, after: true },
        }),
      );
    const guardada = (id: string) =>
      prisma.withTenantContext(negocio.tenantId, (tx) =>
        tx.expenseCategory.findUniqueOrThrow({ where: { id }, select: { affectsProfit: true } }),
      );
    const TRASLADOS = [
      "cash_in_change_fund",
      "cash_in_safe",
      "cash_in_owner",
      "cash_out_safe",
      "cash_out_bank_deposit",
      "cash_out_owner",
    ];

    it("cada fila trae affectsProfit y canAffectProfit al final; todo nace sin marcar", async () => {
      for (const kind of ["expense", "cash_in", "cash_out"]) {
        const filas = await deClase(kind);
        expect(filas.length).toBeGreaterThan(0);
        for (const fila of filas) {
          expect(Object.keys(fila).slice(-2)).toEqual(["affectsProfit", "canAffectProfit"]);
          expect(fila.affectsProfit).toBe(false);
        }
      }
      // Ninguna de gasto se puede marcar: siempre cuenta.
      expect((await deClase("expense")).every((f) => !f.canAffectProfit)).toBe(true);
      // De los ocho sembrados, solo los dos «Otro»; los seis traslados, no.
      for (const code of TRASLADOS) {
        expect(await sembrada(code)).toMatchObject({
          affectsProfit: false,
          canAffectProfit: false,
        });
      }
      for (const code of ["cash_in_other", "cash_out_other"]) {
        expect(await sembrada(code)).toMatchObject({ affectsProfit: false, canAffectProfit: true });
      }
    });

    it("el alta: una de entrada o de retiro se crea marcada y queda en la bitácora; sin decirlo, sin marcar", async () => {
      for (const [name, kind] of [
        ["Renta del local cobrada", "cash_in"],
        ["Préstamo a un empleado", "cash_out"],
      ] as const) {
        const creada = (await crear({ name, kind, affectsProfit: true }).expect(201)).body as Fila;
        expect(creada).toMatchObject({ kind, affectsProfit: true, canAffectProfit: true });
        expect(await leer(creada.id)).toMatchObject({ affectsProfit: true, canAffectProfit: true });
        expect(await guardada(creada.id)).toEqual({ affectsProfit: true });
        const { after } = await bitacora("expenses.category.create", creada.id);
        expect(after).toMatchObject({ kind, affectsProfit: true });
      }
      const sinDecir = (await crear({ name: "Propina recibida", kind: "cash_in" }).expect(201))
        .body as Fila;
      expect(sinDecir).toMatchObject({ affectsProfit: false, canAffectProfit: true });
      const { after } = await bitacora("expenses.category.create", sinDecir.id);
      expect(after).toMatchObject({ affectsProfit: false });
    });

    it("el alta de una de gasto marcada es 422 y no crea nada; sin marcar entra", async () => {
      const res = await crear({ name: "Luz del local marcada", affectsProfit: true }).expect(422);
      expect(codigo(res)).toBe("expenses.affects_profit_expense_kind");
      expect(mensaje(res)).toBe(
        "Los gastos siempre cuentan en tu utilidad: «Afecta la utilidad» solo se marca en una categoría de entrada o de retiro.",
      );
      const lista = (
        (await api(negocio.token).get("/expenses/categories?query=marcada").expect(200)).body as {
          rows: Fila[];
        }
      ).rows;
      expect(lista).toEqual([]);
      const sinMarcar = (await crear({ name: "Luz del local", affectsProfit: false }).expect(201))
        .body as Fila;
      expect(sinMarcar).toMatchObject({
        kind: "expense",
        affectsProfit: false,
        canAffectProfit: false,
      });
      // Con un tipo que no es booleano, el cuerpo es inválido.
      await crear({ name: "Otra luz", kind: "cash_in", affectsProfit: "sí" }).expect(400);
    });

    it("la edición marca y desmarca una propia, con el antes y el después en la bitácora", async () => {
      const id = (
        (await crear({ name: "Venta de cartón", kind: "cash_in" }).expect(201)).body as Fila
      ).id;
      const marcada = await editar(id, { affectsProfit: true }).expect(200);
      expect(marcada.body).toMatchObject({ affectsProfit: true, canAffectProfit: true });
      expect(await guardada(id)).toEqual({ affectsProfit: true });
      let registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({ affectsProfit: false });
      expect(registro.after).toMatchObject({ affectsProfit: true });

      const desmarcada = await editar(id, { affectsProfit: false }).expect(200);
      expect(desmarcada.body).toMatchObject({ affectsProfit: false });
      expect(await guardada(id)).toEqual({ affectsProfit: false });
      registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({ affectsProfit: true });
      expect(registro.after).toMatchObject({ affectsProfit: false });

      // Un cambio que no la toca no la menciona en el después.
      await editar(id, { name: "Venta de cartón usado" }).expect(200);
      registro = await bitacora("expenses.category.update", id);
      expect(registro.before).toMatchObject({ affectsProfit: false });
      expect(registro.after).not.toHaveProperty("affectsProfit");
    });

    it("la edición: marcar un traslado sembrado o una de gasto es 422 y no cambia nada; false se acepta", async () => {
      for (const code of TRASLADOS) {
        const traslado = await sembrada(code);
        const res = await editar(traslado.id, { affectsProfit: true }).expect(422);
        expect(codigo(res)).toBe("expenses.affects_profit_transfer");
        expect(mensaje(res)).toBe(
          "Un traslado nunca cuenta en la utilidad: solo mueve dinero de tu negocio. Márcala en «Otro» o en una categoría propia.",
        );
        expect(await guardada(traslado.id)).toEqual({ affectsProfit: false });
        await editar(traslado.id, { affectsProfit: false }).expect(200);
      }
      const gasto = (await deClase("expense"))[0] as Fila;
      const res = await editar(gasto.id, { affectsProfit: true, name: "Renta nueva" }).expect(422);
      expect(codigo(res)).toBe("expenses.affects_profit_expense_kind");
      expect(await leer(gasto.id)).toMatchObject({ name: gasto.name, affectsProfit: false });
      await editar(gasto.id, { affectsProfit: false }).expect(200);
      // «Otro» sembrado sí se marca (y se deja como estaba).
      const otro = await sembrada("cash_out_other");
      await editar(otro.id, { affectsProfit: true }).expect(200);
      expect(await guardada(otro.id)).toEqual({ affectsProfit: true });
      await editar(otro.id, { affectsProfit: false }).expect(200);
    });

    it("la lista de la caja lleva la marca de cada motivo, para la leyenda de «Motivo» (F10-CASHCAT-09)", async () => {
      const marcada = (
        await crear({ name: "Abono marcado", kind: "cash_in", affectsProfit: true }).expect(201)
      ).body as Fila;
      const lista = (await api(negocio.token).get("/expenses/cashbox/categories").expect(200))
        .body as Record<"payments" | "entries" | "withdrawals", Record<string, unknown>[]>;
      const deLaCaja = lista.entries.find((c) => c.id === marcada.id);
      expect(deLaCaja?.affectsProfit).toBe(true);
      for (const grupo of [lista.payments, lista.entries, lista.withdrawals]) {
        for (const categoria of grupo) {
          expect(Object.keys(categoria)).toEqual([
            "id",
            "code",
            "name",
            "needsNote",
            "affectsProfit",
          ]);
        }
      }
      // Los sembrados nacen sin la marca, y un gasto la trae en false: la leyenda la decide su clase.
      expect(lista.entries.find((c) => c.code === "cash_in_change_fund")?.affectsProfit).toBe(
        false,
      );
      expect(lista.payments.every((c) => c.affectsProfit === false)).toBe(true);
    });
  });
});
