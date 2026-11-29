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
  conPlazo,
  crearMesa,
  encenderMesas,
  esperarEnFila,
  pedirRonda,
  retenerCuenta,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-RESTO-35 — cambiar las personas de una cuenta abierta, por HTTP.
 *
 * Carlos (2026-11-28): «que tal si es la misma mesa pero arriman otra silla
 * para que quepa una persona extra». Los lugares de la mesa son referencia:
 * la cuenta acepta de 1 a 30 personas, y no se quita a una persona que tiene
 * algo pedido. Lo cuida el `FOR UPDATE` de la cuenta, el mismo candado con
 * que la ronda revisa que la persona esté en la mesa.
 */
describe("Restaurante: cambiar las personas de la cuenta (F9-RESTO-35)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  interface Restaurante {
    duena: TenantFixture;
    almacen: string;
    productoId: string;
  }

  /** Un negocio en prueba Plus con mesas encendidas y un platillo con existencias. */
  async function restaurante(prefijo: string): Promise<Restaurante> {
    const duena = await registerTenant(app, prefijo);
    await encenderMesas(app, duena.token);
    const almacen = await almacenInicial(prisma, duena.tenantId);
    const productoId = (await crearProducto(app, duena.token, 90)).id;
    await cargarStock(app, duena.token, almacen, productoId, 100);
    return { duena, almacen, productoId };
  }

  const cambiarPersonas = (token: string, orderId: string, guests: unknown) =>
    http()
      .patch(`/restaurant/orders/${orderId}/guests`)
      .set("Authorization", bearer(token))
      .send({ guests });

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

  describe("cambiar las personas", () => {
    it("el Cajero arrima una silla (200) y la ronda ya acepta a la persona nueva; el Viewer no (403); 31 es 400", async () => {
      const r = await restaurante("resto-guests");
      const cajero = await usuarioConRol(app, r.duena, "seller", "resto-guests-cajero");
      const viewer = await usuarioConRol(app, r.duena, "viewer", "resto-guests-viewer");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, cajero, mesa, 2);

      const subida = await cambiarPersonas(cajero, orderId, 3).expect(200);
      expect(subida.body).toMatchObject({ id: orderId, guests: 3, joinedTables: [] });
      await pedirRonda(app, cajero, orderId, [{ productId: r.productoId, quantity: 1, seat: 3 }]);

      const negada = await cambiarPersonas(viewer, orderId, 4).expect(403);
      expect(negada.body).toMatchObject({ code: "auth.forbidden" });
      const fuera = await cambiarPersonas(cajero, orderId, 31).expect(400);
      expect(fuera.body).toMatchObject({ code: "restaurant.invalid_body" });
      await cambiarPersonas(cajero, orderId, 0).expect(400);
    });

    it("quitar a la persona que tiene algo pedido es 422 con su texto, y la cuenta sigue con sus personas", async () => {
      const r = await restaurante("resto-guests-422");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, r.duena.token, mesa, 3);
      await pedirRonda(app, r.duena.token, orderId, [
        { productId: r.productoId, quantity: 1, seat: 3 },
      ]);

      const res = await cambiarPersonas(r.duena.token, orderId, 2).expect(422);
      expect(res.body).toMatchObject({
        code: "restaurant.guests_below_seats",
        message: "Hay cosas pedidas para la persona 3: pásalas a otra persona antes de quitarla.",
      });
      const leida = await http()
        .get(`/restaurant/orders/${orderId}`)
        .set("Authorization", bearer(r.duena.token))
        .expect(200);
      expect((leida.body as { guests: number }).guests).toBe(3);
    });

    /**
     * La ronda para la persona 3 y quitar a la persona 3 llegan juntas. Otra
     * transacción retiene la cuenta: la ronda llega primero a su candado y
     * quitar la persona se forma detrás. Al soltar, la ronda guarda su
     * renglón y quitar la persona lo VE bajo el candado: 422. Si quitar la
     * persona revisara los renglones antes de tomar la cuenta, contestaría
     * 200 y dejaría un renglón de una persona que ya no está en la mesa.
     */
    it("una ronda para la persona 3 y bajar a 2 al mismo tiempo: se forman en la cuenta y bajar responde 422", async () => {
      const r = await restaurante("resto-guests-race");
      const mesa = await crearMesa(app, r.duena.token, r.almacen);
      const orderId = await abrirCuenta(app, r.duena.token, mesa, 3);

      const candado = await retenerCuenta(prisma, r.duena.tenantId, orderId);
      const ronda = http()
        .post(`/restaurant/orders/${orderId}/lines`)
        .set("Authorization", bearer(r.duena.token))
        .send({ lines: [{ productId: r.productoId, quantity: 1, seat: 3 }] })
        .then((res) => res);
      await esperarEnFila(prisma, candado.pid, 1);
      const bajar = cambiarPersonas(r.duena.token, orderId, 2).then((res) => res);
      await esperarEnFila(prisma, candado.pid, 2);
      await candado.soltar();
      const [rr, rb] = await conPlazo(Promise.all([ronda, bajar]), 15_000, "la ronda y bajar");

      expect({
        ronda: rr.status,
        bajar: rb.status,
        codigo: (rb.body as { code?: string }).code,
      }).toEqual({ ronda: 201, bajar: 422, codigo: "restaurant.guests_below_seats" });
      const guardada = await prisma.withTenantContext(r.duena.tenantId, (tx) =>
        tx.restaurantOrder.findUniqueOrThrow({
          where: { id: orderId },
          select: { guests: true, lines: { select: { seat: true } } },
        }),
      );
      expect(guardada).toEqual({ guests: 3, lines: [{ seat: 3 }] });
    }, 60_000);
  });
});
