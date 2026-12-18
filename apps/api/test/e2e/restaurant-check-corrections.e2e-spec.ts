import { randomUUID } from "node:crypto";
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
import {
  abrirCuenta,
  cobrar,
  crearMesa,
  dividir,
  encenderMesas,
  paraVender,
  pedirRonda,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-RESTO-CUENTAS por HTTP — cancelar una cuenta por cobrar y anular el
 * cobro de una cuenta cobrada, desde «Cuentas por cobrar» de la mesa.
 *
 * Cancelar (`POST /restaurant/orders/:id/checks/:checkId/cancel`) fija:
 *  - motivo obligatorio (422), permiso `restaurant:attend` (403 sin él); una
 *    cuenta a pagar que no es de esa mesa → 404;
 *  - una cobrada → 409 `restaurant.check_already_charged` con su texto nuevo;
 *  - una pendiente: su cotización cancelada y sus renglones anulados con el
 *    motivo; si ya no queda nada por cobrar, la mesa se CIERRA cuando algo se
 *    cobró y se CANCELA con ese motivo cuando no; con renglones sin cuenta
 *    sigue abierta; otra vez sobre la cancelada → 200 sin cambios.
 *
 * Anular el cobro (`…/void-charge`) fija:
 *  - permisos `restaurant:attend` Y `pos:cancel` (el Cajero no lo tiene: 403);
 *    motivo de 3 a 200 (422 `restaurant.void_charge_reason_required`); una
 *    cuenta a pagar que no es de esa mesa → 404;
 *  - una pendiente → 409 `restaurant.check_not_charged`; con la mesa cerrada →
 *    409 `restaurant.void_needs_open_order` con el folio de la venta;
 *  - de punta a punta: la venta se anula como en el historial (el efectivo
 *    sale del esperado y el inventario regresa), la cuenta vuelve a «Por
 *    cobrar» con un folio nuevo y el mismo número, se cobra otra vez «tal
 *    cual» y, al cobrar la última, la mesa se cierra;
 *  - con la venta ya anulada en el historial, «Volver a cobrar» solo re-emite;
 *  - el efectivo que no alcanza → 422 del cajón y nada cambia;
 *  - con el turno del cobro ya cerrado: sin turno abierto de quien anula, 409
 *    `pos.sale_cancel_needs_open_session`; con uno, la «Devolución de venta»
 *    sale de ese turno.
 *
 * Las carreras van en `restaurant-void-charge-concurrency.e2e-spec.ts`.
 */
describe("Restaurante: cancelar y anular el cobro cuenta por cuenta (F10-RESTO-CUENTAS)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Restaurante {
    fx: TenantFixture;
    almacen: string;
    productoId: string;
    mesaId: string;
  }

  /** La cuenta como la responde el API, con lo que miran estas pruebas. */
  interface Detalle {
    id: string;
    status: string;
    cancelReason: string | null;
    checks: {
      id: string;
      quoteId: string;
      folio: string;
      checkNo: number;
      label: string | null;
      status: string;
      saleId: string | null;
      saleFolio: string | null;
      saleStatus: string | null;
    }[];
    seats: {
      seat: number | null;
      lines: {
        id: string;
        state: string;
        checkId: string | null;
        voided: { reason: string } | null;
      }[];
    }[];
  }

  /** Un negocio en prueba Plus con mesas, un platillo de $50 con 100 en existencia, una mesa y el turno abierto. */
  async function restaurante(prefijo: string): Promise<Restaurante> {
    const fx = await registerTenant(app, prefijo);
    await encenderMesas(app, fx.token);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const productoId = (await crearProducto(app, fx.token, 50)).id;
    await cargarStock(app, fx.token, almacen, productoId, 100);
    const mesaId = await crearMesa(app, fx.token, almacen);
    await http().post("/pos/session").set("Authorization", bearer(fx.token)).send({}).expect(201);
    return { fx, almacen, productoId, mesaId };
  }

  /** La mesa abierta con un platillo por persona, dividida por persona. */
  async function dividida(r: Restaurante, personas: number, mesaId = r.mesaId): Promise<Detalle> {
    const orderId = await abrirCuenta(app, r.fx.token, mesaId, personas);
    await pedirRonda(
      app,
      r.fx.token,
      orderId,
      Array.from({ length: personas }, (_, i) => ({
        productId: r.productoId,
        quantity: 1,
        seat: i + 1,
      })),
    );
    return (await dividir(app, r.fx.token, orderId, { mode: "by_seat" })) as unknown as Detalle;
  }

  /** La caja carga el folio y lo cobra en efectivo, tal cual. */
  async function cobrarFolio(r: Restaurante, folio: string) {
    const res = await cobrar(app, r.fx.token, await paraVender(app, r.fx.token, folio)).expect(201);
    return res.body as {
      id: string;
      folio: string;
      annotations: { labelKey: string; value: string }[];
    };
  }

  const cancelarCuenta = (token: string, orderId: string, checkId: string, cuerpo: object) =>
    http()
      .post(`/restaurant/orders/${orderId}/checks/${checkId}/cancel`)
      .set("Authorization", bearer(token))
      .send(cuerpo);

  const anularCobro = (token: string, orderId: string, checkId: string, cuerpo: object) =>
    http()
      .post(`/restaurant/orders/${orderId}/checks/${checkId}/void-charge`)
      .set("Authorization", bearer(token))
      .send(cuerpo);

  const leer = async (r: Restaurante, orderId: string) =>
    (
      await http()
        .get(`/restaurant/orders/${orderId}`)
        .set("Authorization", bearer(r.fx.token))
        .expect(200)
    ).body as Detalle;

  const estadoDeLaMesa = async (r: Restaurante, mesaId = r.mesaId) => {
    const mesas = await http()
      .get("/restaurant/tables")
      .set("Authorization", bearer(r.fx.token))
      .expect(200);
    return (mesas.body as { id: string; state: string }[]).find((m) => m.id === mesaId)?.state;
  };

  const existencia = async (r: Restaurante) =>
    Number(
      (
        await prisma.withTenantContext(r.fx.tenantId, (tx) =>
          tx.stockByWarehouse.findFirstOrThrow({
            where: { productId: r.productoId, warehouseId: r.almacen },
            select: { quantity: true },
          }),
        )
      ).quantity,
    );

  const esperado = async (r: Restaurante) =>
    Number(
      (
        (
          await http()
            .get("/pos/session/totals")
            .set("Authorization", bearer(r.fx.token))
            .expect(200)
        ).body as { expectedCash: string }
      ).expectedCash,
    );

  const bitacora = (r: Restaurante, action: string) =>
    prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId: r.fx.tenantId, action },
        select: { resourceId: true, before: true, after: true },
        orderBy: { createdAt: "asc" },
      }),
    );

  const cotizaciones = (r: Restaurante) =>
    prisma.withTenantContext(r.fx.tenantId, (tx) =>
      tx.quote.findMany({
        where: { tenantId: r.fx.tenantId },
        select: { folio: true, status: true },
        orderBy: { folio: "asc" },
      }),
    );

  const mensaje = (res: { body: unknown }) => res.body as { code: string; message: string };

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("cancelar una cuenta por cobrar", () => {
    it("sin motivo → 422; quien solo lee → 403; una cobrada → 409 con su texto nuevo; nada cambia", async () => {
      const r = await restaurante("resto-cancel-check-reglas");
      const cuenta = await dividida(r, 2);
      const [primera, segunda] = cuenta.checks;
      if (primera === undefined || segunda === undefined) throw new Error("Faltan cuentas");
      await cobrarFolio(r, primera.folio);
      const consulta = await usuarioConRol(app, r.fx, "viewer", "resto-cancel-check-viewer");

      const sinMotivo = await cancelarCuenta(r.fx.token, cuenta.id, segunda.id, {}).expect(422);
      const enBlanco = await cancelarCuenta(r.fx.token, cuenta.id, segunda.id, {
        reason: "   ",
      }).expect(422);
      await cancelarCuenta(consulta, cuenta.id, segunda.id, { reason: "Se fue" }).expect(403);
      const ajena = await cancelarCuenta(r.fx.token, cuenta.id, randomUUID(), {
        reason: "Se fue",
      }).expect(404);
      expect(mensaje(ajena).code).toBe("restaurant.check_not_found");
      const cobrada = await cancelarCuenta(r.fx.token, cuenta.id, primera.id, {
        reason: "Se fue",
      }).expect(409);

      expect(mensaje(sinMotivo)).toMatchObject({
        code: "restaurant.cancel_reason_required",
        message: "Explica por qué se cancela la cuenta.",
      });
      expect(mensaje(enBlanco).code).toBe("restaurant.cancel_reason_required");
      expect(mensaje(cobrada)).toEqual(
        expect.objectContaining({
          code: "restaurant.check_already_charged",
          message: "Esa cuenta ya se cobró: para corregirla usa «Anular cobro».",
        }),
      );
      const despues = await leer(r, cuenta.id);
      expect({ status: despues.status, checks: despues.checks.map((c) => c.status) }).toEqual({
        status: "open",
        checks: ["charged", "pending"],
      });
      expect(await bitacora(r, "restaurant.check.cancel")).toEqual([]);
    });

    it("con otra ya cobrada: sus renglones quedan anulados con el motivo, su cotización cancelada y la mesa se CIERRA", async () => {
      const r = await restaurante("resto-cancel-check-cierra");
      const cuenta = await dividida(r, 2);
      const [primera, segunda] = cuenta.checks;
      if (primera === undefined || segunda === undefined) throw new Error("Faltan cuentas");
      await cobrarFolio(r, primera.folio);

      const res = await cancelarCuenta(r.fx.token, cuenta.id, segunda.id, {
        reason: "  Se fue sin pagar  ",
      }).expect(200);

      const detalle = res.body as Detalle;
      expect(detalle.status).toBe("closed");
      expect(detalle.checks.map((c) => [c.id, c.status])).toEqual([
        [primera.id, "charged"],
        [segunda.id, "canceled"],
      ]);
      expect(
        detalle.seats.map((g) => [g.seat, g.lines.map((l) => [l.state, l.voided?.reason ?? null])]),
      ).toEqual([
        [1, [["charged", null]]],
        [2, [["voided", "Se fue sin pagar"]]],
      ]);
      expect(await cotizaciones(r)).toEqual([
        { folio: "COT-000001", status: "loaded" },
        { folio: "COT-000002", status: "canceled" },
      ]);
      const anulado = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
        tx.restaurantOrderLine.findFirstOrThrow({
          where: { orderId: cuenta.id, seat: 2 },
          select: { checkId: true, voidedBy: true, voidReason: true, voidedAt: true },
        }),
      );
      expect(anulado).toMatchObject({
        checkId: null,
        voidedBy: r.fx.userId,
        voidReason: "Se fue sin pagar",
      });
      expect(anulado.voidedAt).not.toBeNull();
      expect(await estadoDeLaMesa(r)).toBe("free");
      expect(await bitacora(r, "restaurant.check.cancel")).toEqual([
        {
          resourceId: segunda.id,
          before: { orderFolio: expect.any(String), checkNo: 2, folio: "COT-000002" },
          after: { reason: "Se fue sin pagar", voidedLines: 1 },
        },
      ]);
      expect((await bitacora(r, "restaurant.order.close")).map((b) => b.resourceId)).toEqual([
        cuenta.id,
      ]);
    });

    it("sin nada cobrado, cancelar la única cuenta CANCELA la mesa con ese motivo y la libera", async () => {
      const r = await restaurante("resto-cancel-check-cancela");
      const cuenta = await dividida(r, 1);
      const [unica] = cuenta.checks;
      if (unica === undefined) throw new Error("Falta la cuenta");

      const res = await cancelarCuenta(r.fx.token, cuenta.id, unica.id, {
        reason: "Se fueron",
      }).expect(200);

      expect(res.body).toMatchObject({
        status: "canceled",
        cancelReason: "Se fueron",
        checks: [{ id: unica.id, status: "canceled" }],
      });
      expect(await estadoDeLaMesa(r)).toBe("free");
      expect(
        (await bitacora(r, "restaurant.order.cancel")).map((b) => [b.resourceId, b.after]),
      ).toEqual([
        [cuenta.id, { status: "canceled", reason: "Se fueron", quotesCanceled: [unica.quoteId] }],
      ]);
    });

    it("con renglones pedidos después, la mesa sigue abierta; cancelarla otra vez responde 200 sin cambios", async () => {
      const r = await restaurante("resto-cancel-check-sigue");
      const cuenta = await dividida(r, 1);
      const [unica] = cuenta.checks;
      if (unica === undefined) throw new Error("Falta la cuenta");
      await pedirRonda(app, r.fx.token, cuenta.id, [
        { productId: r.productoId, quantity: 2, seat: 1 },
      ]);

      const primera = await cancelarCuenta(r.fx.token, cuenta.id, unica.id, {
        reason: "Lo pidió mal",
      }).expect(200);
      const otraVez = await cancelarCuenta(r.fx.token, cuenta.id, unica.id, {
        reason: "Otra vez",
      }).expect(200);

      const detalle = primera.body as Detalle;
      expect(detalle.status).toBe("open");
      expect(detalle.seats.flatMap((g) => g.lines.map((l) => l.state))).toEqual([
        "voided",
        "pending",
      ]);
      expect(otraVez.body).toEqual(primera.body);
      expect(await bitacora(r, "restaurant.check.cancel")).toHaveLength(1);
      expect(await estadoDeLaMesa(r)).toBe("occupied");
    });
  });

  describe("anular el cobro de una cuenta", () => {
    it("de punta a punta: cobrar → anular → vuelve a Por cobrar con folio nuevo → cobrarla tal cual → la mesa se cierra", async () => {
      const r = await restaurante("resto-void-charge");
      const otraMesa = await crearMesa(app, r.fx.token, r.almacen, "Mesa 2");
      const orderIdDe = await abrirCuenta(app, r.fx.token, r.mesaId, 2);
      await http()
        .post(`/restaurant/orders/${orderIdDe}/join`)
        .set("Authorization", bearer(r.fx.token))
        .send({ tableId: otraMesa })
        .expect(200);
      await pedirRonda(app, r.fx.token, orderIdDe, [
        { productId: r.productoId, quantity: 1, seat: 1 },
        { productId: r.productoId, quantity: 2, seat: 2 },
      ]);
      const cuenta = (await dividir(app, r.fx.token, orderIdDe, {
        mode: "by_seat",
      })) as unknown as Detalle;
      const [primera, segunda] = cuenta.checks;
      if (primera === undefined || segunda === undefined) throw new Error("Faltan cuentas");
      const stockAntes = await existencia(r);

      const venta = await cobrarFolio(r, primera.folio);
      expect(venta.annotations.map((a) => [a.labelKey, a.value])).toEqual([
        ["restaurant.saleAnnotation.table", "1"],
        ["restaurant.saleAnnotation.joined", "Mesa 1, Mesa 2"],
        ["restaurant.saleAnnotation.check", "1 de 2"],
        ["restaurant.saleAnnotation.charged", "1 de 2"],
      ]);
      expect(await existencia(r)).toBe(stockAntes - 1);
      expect(await esperado(r)).toBe(50);
      const cobrada = (await leer(r, cuenta.id)).checks[0];
      expect(cobrada).toMatchObject({
        status: "charged",
        saleId: venta.id,
        saleFolio: venta.folio,
        saleStatus: "completed",
      });

      const res = await anularCobro(r.fx.token, cuenta.id, primera.id, {
        reason: "Cobró de más",
      }).expect(200);

      const detalle = res.body as Detalle;
      expect(detalle.status).toBe("open");
      expect(
        detalle.checks.map((c) => [c.checkNo, c.folio, c.status, c.saleFolio, c.saleStatus]),
      ).toEqual([
        [1, "COT-000001", "canceled", venta.folio, "canceled"],
        [1, "COT-000003", "pending", null, null],
        [2, "COT-000002", "pending", null, null],
      ]);
      const nueva = detalle.checks[1];
      if (nueva === undefined) throw new Error("Falta la cuenta re-emitida");
      expect(nueva.id).not.toBe(primera.id);
      expect(nueva.label).toBe(primera.label);
      expect(detalle.seats.map((g) => g.lines.map((l) => [l.state, l.checkId]))).toEqual([
        [["billing", nueva.id]],
        [["billing", segunda.id]],
      ]);
      // La venta se anuló como en el historial: el efectivo salió del esperado
      // y el inventario regresó.
      const anulada = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
        tx.sale.findUniqueOrThrow({
          where: { id: venta.id },
          select: { status: true, cancelReason: true, canceledBy: true },
        }),
      );
      expect(anulada).toEqual({
        status: "canceled",
        cancelReason: "Cobró de más",
        canceledBy: r.fx.userId,
      });
      expect(await existencia(r)).toBe(stockAntes);
      expect(await esperado(r)).toBe(0);
      // La cotización vieja se queda cargada con su venta anulada; la nueva es
      // del módulo, se cobra tal cual y trae los mismos renglones.
      const [vieja, clonada] = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
        Promise.all(
          [primera.quoteId, nueva.quoteId].map((id) =>
            tx.quote.findUniqueOrThrow({
              where: { id },
              select: {
                status: true,
                total: true,
                taxTotal: true,
                channelId: true,
                chargeAsIs: true,
                sourceModule: true,
                sourceRef: true,
                lines: {
                  select: { sourceRef: true, quantity: true, unitPrice: true, lineTotal: true },
                  orderBy: { lineNo: "asc" },
                },
              },
            }),
          ),
        ),
      );
      expect(vieja?.status).toBe("loaded");
      expect(clonada).toEqual({
        ...vieja,
        status: "open",
        sourceRef: nueva.id,
      });
      expect(clonada?.chargeAsIs).toBe(true);
      expect(await bitacora(r, "restaurant.check.void_charge")).toEqual([
        {
          resourceId: primera.id,
          before: {
            orderFolio: expect.any(String),
            checkNo: 1,
            folio: "COT-000001",
            saleFolio: venta.folio,
          },
          after: {
            reason: "Cobró de más",
            saleCanceled: true,
            checkId: nueva.id,
            folio: "COT-000003",
          },
        },
      ]);

      // Se cobra otra vez, tal cual, con el folio nuevo; y luego la otra.
      const otraVez = await cobrarFolio(r, "COT-000003");
      expect(otraVez.annotations.map((a) => [a.labelKey, a.value]).slice(2)).toEqual([
        ["restaurant.saleAnnotation.check", "1 de 2"],
        ["restaurant.saleAnnotation.charged", "1 de 2"],
      ]);
      expect((await leer(r, cuenta.id)).status).toBe("open");
      const ultima = await cobrarFolio(r, segunda.folio);
      expect(ultima.annotations.at(-1)).toMatchObject({ value: "2 de 2" });
      const cerrada = await leer(r, cuenta.id);
      expect(cerrada.status).toBe("closed");
      expect(cerrada.checks.map((c) => c.status)).toEqual(["canceled", "charged", "charged"]);
      expect(await estadoDeLaMesa(r)).toBe("free");
      expect(await existencia(r)).toBe(stockAntes - 3);

      // Con la mesa cerrada ya no se anula aquí: el historial de ventas.
      const tarde = await anularCobro(r.fx.token, cuenta.id, segunda.id, {
        reason: "Cobró de más",
      }).expect(409);
      expect(mensaje(tarde)).toMatchObject({
        code: "restaurant.void_needs_open_order",
        message: `La mesa ya se cerró: anula la venta ${ultima.folio} en el historial de ventas.`,
      });
    });

    it("el Cajero (sin pos:cancel) → 403; sin motivo o de menos de 3 → 422; una pendiente → 409 check_not_charged", async () => {
      const r = await restaurante("resto-void-charge-reglas");
      const cuenta = await dividida(r, 2);
      const [primera, segunda] = cuenta.checks;
      if (primera === undefined || segunda === undefined) throw new Error("Faltan cuentas");
      await cobrarFolio(r, primera.folio);
      const cajero = await usuarioConRol(app, r.fx, "seller", "resto-void-charge-cajero");

      await anularCobro(cajero, cuenta.id, primera.id, { reason: "Cobró de más" }).expect(403);
      const ajena = await anularCobro(r.fx.token, cuenta.id, randomUUID(), {
        reason: "Cobró de más",
      }).expect(404);
      expect(mensaje(ajena).code).toBe("restaurant.check_not_found");
      const sinMotivo = await anularCobro(r.fx.token, cuenta.id, primera.id, {}).expect(422);
      const corto = await anularCobro(r.fx.token, cuenta.id, primera.id, {
        reason: " ok ",
      }).expect(422);
      const pendiente = await anularCobro(r.fx.token, cuenta.id, segunda.id, {
        reason: "Cobró de más",
      }).expect(409);

      expect(mensaje(sinMotivo)).toMatchObject({
        code: "restaurant.void_charge_reason_required",
        message: "Explica por qué se anula el cobro.",
      });
      expect(mensaje(corto).code).toBe("restaurant.void_charge_reason_required");
      expect(mensaje(pendiente)).toMatchObject({
        code: "restaurant.check_not_charged",
        message: "Esa cuenta no está cobrada: no hay cobro que anular.",
      });
      const despues = await leer(r, cuenta.id);
      expect(despues.checks.map((c) => [c.status, c.saleStatus])).toEqual([
        ["charged", "completed"],
        ["pending", null],
      ]);
      expect(await bitacora(r, "restaurant.check.void_charge")).toEqual([]);
    });

    it("con la venta ya anulada en el historial, «Volver a cobrar» solo re-emite la cuenta", async () => {
      const r = await restaurante("resto-void-charge-historial");
      const cuenta = await dividida(r, 2);
      const [primera] = cuenta.checks;
      if (primera === undefined) throw new Error("Falta la cuenta");
      const venta = await cobrarFolio(r, primera.folio);
      await http()
        .post(`/pos/sales/${venta.id}/cancel`)
        .set("Authorization", bearer(r.fx.token))
        .send({ reason: "Desde el historial" })
        .expect(200);
      const antes = await leer(r, cuenta.id);
      expect(antes.checks[0]).toMatchObject({ status: "charged", saleStatus: "canceled" });
      const stock = await existencia(r);
      const efectivo = await esperado(r);
      const devoluciones = () =>
        prisma.withTenantContext(r.fx.tenantId, (tx) =>
          tx.stockMovement.count({ where: { saleId: venta.id, direction: "entry" } }),
        );
      const devueltas = await devoluciones();

      const res = await anularCobro(r.fx.token, cuenta.id, primera.id, {
        reason: "Volver a cobrar",
      }).expect(200);

      expect((res.body as Detalle).checks.map((c) => [c.folio, c.status, c.saleStatus])).toEqual([
        ["COT-000001", "canceled", "canceled"],
        ["COT-000003", "pending", null],
        ["COT-000002", "pending", null],
      ]);
      // La venta conserva su anulación del historial; nada se devuelve dos veces.
      const fila = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
        tx.sale.findUniqueOrThrow({ where: { id: venta.id }, select: { cancelReason: true } }),
      );
      expect(fila.cancelReason).toBe("Desde el historial");
      expect(await existencia(r)).toBe(stock);
      expect(await esperado(r)).toBe(efectivo);
      expect(await devoluciones()).toBe(devueltas);
      expect((await bitacora(r, "restaurant.check.void_charge"))[0]?.after).toMatchObject({
        saleCanceled: false,
      });
    });

    it("si el cajón no alcanza para devolver el efectivo: 422 del cajón y nada cambia", async () => {
      const r = await restaurante("resto-void-charge-cajon");
      const cuenta = await dividida(r, 2);
      const [primera] = cuenta.checks;
      if (primera === undefined) throw new Error("Falta la cuenta");
      const venta = await cobrarFolio(r, primera.folio);
      await http()
        .post("/pos/session/movements")
        .set("Authorization", bearer(r.fx.token))
        .send({ type: "out", reason: "safe", amount: 30 })
        .expect(201);
      const stock = await existencia(r);
      const antes = await leer(r, cuenta.id);

      const res = await anularCobro(r.fx.token, cuenta.id, primera.id, {
        reason: "Cobró de más",
      }).expect(422);

      expect(mensaje(res).code).toBe("pos.sale_cancel_exceeds_drawer");
      expect(await leer(r, cuenta.id)).toEqual(antes);
      const fila = await prisma.withTenantContext(r.fx.tenantId, (tx) =>
        tx.sale.findUniqueOrThrow({ where: { id: venta.id }, select: { status: true } }),
      );
      expect(fila.status).toBe("completed");
      expect(await existencia(r)).toBe(stock);
      expect(await esperado(r)).toBe(20);
      expect(await cotizaciones(r)).toEqual([
        { folio: "COT-000001", status: "loaded" },
        { folio: "COT-000002", status: "open" },
      ]);
      expect(await bitacora(r, "restaurant.check.void_charge")).toEqual([]);
    });

    it("con el turno del cobro ya cerrado: sin turno abierto, 409; con uno, la devolución sale de ese turno", async () => {
      const r = await restaurante("resto-void-charge-cerrado");
      const cuenta = await dividida(r, 2);
      const [primera] = cuenta.checks;
      if (primera === undefined) throw new Error("Falta la cuenta");
      const venta = await cobrarFolio(r, primera.folio);
      await http()
        .post("/pos/session/close")
        .set("Authorization", bearer(r.fx.token))
        .send({ declaredCash: 50 })
        .expect(200);
      const antes = await leer(r, cuenta.id);
      const devolucion = () =>
        prisma.withTenantContext(r.fx.tenantId, (tx) =>
          tx.cashMovement.findFirst({
            where: { saleId: venta.id },
            select: { type: true, reason: true, amount: true, note: true },
          }),
        );
      const estado = async () =>
        (
          await prisma.withTenantContext(r.fx.tenantId, (tx) =>
            tx.sale.findUniqueOrThrow({ where: { id: venta.id }, select: { status: true } }),
          )
        ).status;

      const rebota = await anularCobro(r.fx.token, cuenta.id, primera.id, {
        reason: "Cobró de más",
      }).expect(409);

      expect(mensaje(rebota).code).toBe("pos.sale_cancel_needs_open_session");
      expect(await leer(r, cuenta.id)).toEqual(antes);
      expect(await estado()).toBe("completed");
      expect(await devolucion()).toBeNull();

      await http()
        .post("/pos/session")
        .set("Authorization", bearer(r.fx.token))
        .send({ openingCash: 100 })
        .expect(201);
      await anularCobro(r.fx.token, cuenta.id, primera.id, { reason: "Cobró de más" }).expect(200);

      expect(await estado()).toBe("canceled");
      expect(await esperado(r)).toBe(50);
      const fila = await devolucion();
      expect(fila).toEqual(
        expect.objectContaining({ type: "out", reason: "sale_refund", note: venta.folio }),
      );
      expect(fila?.amount.toString()).toBe("50");
    });
  });
});
