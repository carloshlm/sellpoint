import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/services/token.service";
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
  crearMesa,
  dividir,
  encenderMesas,
  pedirRonda,
} from "./support/restaurant-http";
import { startTestApp } from "./support/start-test-app";

interface RolHttp {
  id: string;
  name: string;
  systemKey: string | null;
  permissionCodes: string[];
}

/**
 * F10-TIPS-REG (S13) — el rol de fábrica «Mesero», por HTTP.
 *
 * Fija: el rol nace cuando el tipo del negocio atiende en mesa (restaurante o
 * cafetería) y no en otros; cambiar de tipo lo crea si falta y volver a otro
 * no lo borra; y un usuario con ese rol atiende una mesa de punta a punta
 * (abre, busca, pide, pide la cuenta) sin poder cobrar ni tocar la caja ni
 * acomodar las mesas. El Cajero sigue pudiendo buscar con el endpoint nuevo.
 */
describe("El rol Mesero (F10-TIPS-REG S13)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tokens: TokenService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    tokens = app.get(TokenService);
  });

  afterAll(async () => {
    await app.close();
  });

  const roles = async (token: string): Promise<RolHttp[]> =>
    (await http().get("/roles").set("Authorization", bearer(token)).expect(200)).body as RolHttp[];

  const tipo = (token: string, businessType: string | null) =>
    http()
      .patch("/tenants/me")
      .set("Authorization", bearer(token))
      .send({ businessType })
      .expect(200);

  /** Un token con los permisos REALES del rol, como lo tendría un usuario de ese rol. */
  const comoRol = (fx: TenantFixture, rol: RolHttp): string =>
    tokens.signAccessToken({
      sub: fx.userId,
      tenantId: fx.tenantId,
      permissions: rol.permissionCodes,
      locale: "es",
    });

  it("un negocio de restaurante tiene el rol «Mesero» con la clave waiter y solo sus dos permisos", async () => {
    const fx = await registerTenant(app, "waiter-resto");
    await tipo(fx.token, "restaurant");

    const todos = await roles(fx.token);
    const mesero = todos.find((r) => r.systemKey === "waiter");

    expect(mesero).toMatchObject({ name: "Mesero", userCount: 0 });
    expect([...(mesero?.permissionCodes ?? [])].sort()).toEqual([
      "restaurant:attend",
      "restaurant:read",
    ]);
    // Los cuatro de siempre, intactos, y uno solo de cada clave.
    expect(todos.map((r) => r.systemKey).sort()).toEqual([
      "admin",
      "manager",
      "seller",
      "viewer",
      "waiter",
    ]);
    const cajero = todos.find((r) => r.systemKey === "seller");
    expect(cajero?.permissionCodes).toEqual(
      expect.arrayContaining(["pos:sell", "restaurant:read", "restaurant:attend"]),
    );
    expect(cajero?.permissionCodes).not.toContain("restaurant:manage");
  });

  it("el dueño de un negocio en inglés lo recibe como «Server»", async () => {
    const fx = await registerTenant(app, "waiter-en", { locale: "en" });
    await tipo(fx.token, "cafe");

    const mesero = (await roles(fx.token)).find((r) => r.systemKey === "waiter");

    expect(mesero?.name).toBe("Server");
  });

  it("una farmacia no lo tiene; cambiar el tipo a cafetería lo crea; volver a farmacia no lo borra", async () => {
    const fx = await registerTenant(app, "waiter-cambio");
    await tipo(fx.token, "pharmacy");
    expect((await roles(fx.token)).some((r) => r.systemKey === "waiter")).toBe(false);

    await tipo(fx.token, "cafe");
    const creado = (await roles(fx.token)).find((r) => r.systemKey === "waiter");
    expect(creado).toMatchObject({ name: "Mesero" });

    await tipo(fx.token, "pharmacy");
    await tipo(fx.token, null);
    const despues = (await roles(fx.token)).filter((r) => r.systemKey === "waiter");
    expect(despues.map((r) => r.id)).toEqual([creado?.id]);

    // Volver a un tipo con el rasgo no crea un segundo.
    await tipo(fx.token, "restaurant");
    expect((await roles(fx.token)).filter((r) => r.systemKey === "waiter")).toHaveLength(1);

    // Y el cambio queda en la bitácora una sola vez.
    const notas = await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.auditLog.count({ where: { tenantId: fx.tenantId, action: "role.waiter_provisioned" } }),
    );
    expect(notas).toBe(1);
  });

  // El verificador lo cazó: un Mesero que el negocio BORRÓ volvía a nacer con
  // cualquier guardado del tipo (el asistente lo manda siempre). Solo nace al
  // PASAR de un tipo sin mesas a uno con mesas.
  it("un Mesero borrado no vuelve a nacer al guardar otra vez un tipo con mesas; sí al pasar de uno sin mesas", async () => {
    const fx = await registerTenant(app, "waiter-borrado");
    await tipo(fx.token, "restaurant");
    const creado = (await roles(fx.token)).find((r) => r.systemKey === "waiter") as RolHttp;
    const borrado = await http()
      .delete(`/roles/${creado.id}`)
      .set("Authorization", bearer(fx.token));
    expect([200, 204]).toContain(borrado.status);

    await tipo(fx.token, "restaurant");
    await tipo(fx.token, "cafe");
    expect((await roles(fx.token)).some((r) => r.systemKey === "waiter")).toBe(false);

    await tipo(fx.token, "pharmacy");
    await tipo(fx.token, "restaurant");
    expect((await roles(fx.token)).filter((r) => r.systemKey === "waiter")).toHaveLength(1);
  });

  it("un negocio con su propio rol «Mesero» no recibe otro al cambiar a restaurante", async () => {
    const fx = await registerTenant(app, "waiter-propio");
    await http()
      .post("/roles")
      .set("Authorization", bearer(fx.token))
      .send({ name: "Mesero", permissionCodes: ["restaurant:read"] })
      .expect(201);

    await tipo(fx.token, "restaurant");

    const todos = await roles(fx.token);
    expect(todos.filter((r) => r.systemKey === "waiter")).toEqual([]);
    expect(todos.filter((r) => r.name === "Mesero")).toHaveLength(1);
  });

  it("un usuario con el rol Mesero abre una mesa, busca, pide y pide la cuenta; no puede cobrar ni tocar la caja ni las mesas", async () => {
    const fx = await registerTenant(app, "waiter-flujo");
    await encenderMesas(app, fx.token);
    await tipo(fx.token, "restaurant");
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const producto = await crearProducto(app, fx.token, 40);
    await cargarStock(app, fx.token, almacen, producto.id, 20);
    const mesa = await crearMesa(app, fx.token, almacen, `Mesa ${randomUUID().slice(0, 4)}`);

    const todos = await roles(fx.token);
    const mesero = comoRol(fx, todos.find((r) => r.systemKey === "waiter") as RolHttp);
    const cajero = comoRol(fx, todos.find((r) => r.systemKey === "seller") as RolHttp);

    // Atiende: abre, busca con el buscador del restaurante, pide y pide la cuenta.
    const cuenta = await abrirCuenta(app, mesero, mesa, 2);
    const busqueda = await http()
      .get(`/restaurant/orders/${cuenta}/lookup`)
      .query({ q: producto.sku })
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect(busqueda.body).toMatchObject({
      warehouseId: almacen,
      items: [expect.objectContaining({ type: "product", id: producto.id })],
    });
    await pedirRonda(app, mesero, cuenta, [{ productId: producto.id, quantity: 2, seat: 1 }]);
    const dividida = await dividir(app, mesero, cuenta, { mode: "single" });
    expect(dividida.checks).toHaveLength(1);

    // El buscador de la cuenta solo trae productos y servicios: una cotización
    // (aquí, la cuenta que se acaba de pedir) no se asoma por su folio, aunque
    // el buscador de la caja sí la encuentre (el verificador lo cazó).
    const porFolio = await http()
      .get(`/restaurant/orders/${cuenta}/lookup`)
      .query({ q: dividida.checks[0]?.folio })
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect(
      (porFolio.body as { items: { type: string }[] }).items.filter((i) => i.type === "quote"),
    ).toEqual([]);

    // La sucursal es la de la cuenta: un `warehouseId` en la consulta no la cambia.
    const otraSucursal = await http()
      .get(`/restaurant/orders/${cuenta}/lookup`)
      .query({ q: producto.sku, warehouseId: randomUUID() })
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect(otraSucursal.body).toMatchObject({ warehouseId: almacen });

    // No cobra, no toca la caja, no acomoda el salón.
    const prohibidos = [
      http().get("/pos/lookup").query({ q: producto.sku }),
      http().post("/pos/sales").send({ paymentMethod: "cash", lines: [] }),
      http()
        .post(`/restaurant/orders/${cuenta}/checks/${dividida.checks[0]?.id}/void-charge`)
        .send({ reason: "prueba" }),
      http().post("/restaurant/tables").send({ warehouseId: almacen, name: "Otra", seats: 2 }),
    ];
    for (const peticion of prohibidos) {
      await peticion.set("Authorization", bearer(mesero)).expect(403);
    }

    // El Cajero, que cobra y atiende, sigue pudiendo buscar con el endpoint nuevo.
    const delCajero = await http()
      .get(`/restaurant/orders/${cuenta}/lookup`)
      .query({ q: producto.sku })
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect(delCajero.body).toEqual(busqueda.body);
  });

  /**
   * El salón y «Cuentas» no piden nada hasta saber la sucursal, y pedían la
   * lista a la caja (`GET /pos/warehouses`, con `pos:sell`): el Mesero, que no
   * cobra, recibía 403 y veía «No hay sucursales disponibles» con su sucursal
   * bien asignada. El restaurante trae su propia lista, con `restaurant:read`.
   * Aquí el usuario es REAL y tiene SOLO ese rol, que es lo que faltaba probar.
   */
  it("un usuario con SOLO el rol Mesero recibe sus sucursales y con ellas ve su salón y sus cuentas", async () => {
    const fx = await registerTenant(app, "waiter-sucursales");
    await encenderMesas(app, fx.token);
    await tipo(fx.token, "restaurant");
    const principal = await almacenInicial(prisma, fx.tenantId);
    const { norte, sur } = await prisma.withTenantContext(fx.tenantId, async (tx) => {
      const crear = (name: string) =>
        tx.warehouse.create({
          data: { tenantId: fx.tenantId, code: `WH-${randomUUID().slice(0, 8)}`, name },
          select: { id: true },
        });
      return { norte: (await crear("Norte")).id, sur: (await crear("Sur")).id };
    });
    const mesa = await crearMesa(app, fx.token, norte, "Mesa Norte");
    await crearMesa(app, fx.token, principal, "Mesa Principal");
    const mesero = await usuarioConRol(app, fx, "waiter", "waiter-sucursales");
    const { sub } = JSON.parse(Buffer.from(mesero.split(".")[1] ?? "", "base64url").toString()) as {
      sub: string;
    };
    await http()
      .put(`/users/${sub}/warehouse-scope`)
      .set("Authorization", bearer(fx.token))
      .send({ warehouseIds: [norte, sur] })
      .expect(200);
    // Sur se cierra DESPUÉS de asignarla: el alcance no acepta una inactiva.
    await prisma.withTenantContext(fx.tenantId, (tx) =>
      tx.warehouse.update({ where: { id: sur }, data: { isActive: false } }),
    );

    // Ni la principal (fuera de su alcance) ni Sur (cerrada); y de Norte, solo
    // lo que se elige en pantalla: ni su correo, ni su teléfono, ni sus campos.
    const sucursales = await http()
      .get("/restaurant/warehouses")
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect(sucursales.body).toEqual([{ id: norte, name: "Norte" }]);

    // Con lo que la lista ofrece, la pantalla pide el salón y las cuentas.
    const salon = await http()
      .get("/restaurant/tables")
      .query({ warehouseId: norte, active: "true" })
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect((salon.body as { name: string }[]).map((m) => m.name)).toEqual(["Mesa Norte"]);
    const cuenta = await abrirCuenta(app, mesero, mesa, 2);
    const cuentas = await http()
      .get("/restaurant/orders")
      .query({ warehouseId: norte, status: "all" })
      .set("Authorization", bearer(mesero))
      .expect(200);
    expect((cuentas.body as { items: { id: string }[] }).items.map((c) => c.id)).toEqual([cuenta]);

    // Sin darle la llave de la caja ni la de la administración de sucursales.
    await http().get("/pos/warehouses").set("Authorization", bearer(mesero)).expect(403);
    await http()
      .get("/warehouses")
      .query({ scoped: "true" })
      .set("Authorization", bearer(mesero))
      .expect(403);
  });

  it("las sucursales del restaurante: el Cajero y la dueña las reciben; sin restaurant:read, 403", async () => {
    const fx = await registerTenant(app, "waiter-sucursales-roles");
    await encenderMesas(app, fx.token);
    const principal = await almacenInicial(prisma, fx.tenantId);
    const cajero = await usuarioConRol(app, fx, "seller", "waiter-sucursales-seller");

    for (const token of [cajero, fx.token]) {
      const res = await http()
        .get("/restaurant/warehouses")
        .set("Authorization", bearer(token))
        .expect(200);
      expect((res.body as { id: string }[]).map((w) => w.id)).toEqual([principal]);
    }

    const soloVende = tokens.signAccessToken({
      sub: fx.userId,
      tenantId: fx.tenantId,
      permissions: ["pos:sell"],
      locale: "es",
    });
    await http().get("/restaurant/warehouses").set("Authorization", bearer(soloVende)).expect(403);
  });

  it("el buscador de la cuenta: 404 con una cuenta ajena o inventada, 400 sin texto, 403 sin restaurant:attend, 409 con la cuenta cerrada", async () => {
    const fx = await registerTenant(app, "waiter-borde");
    const otro = await registerTenant(app, "waiter-ajeno");
    for (const f of [fx, otro]) await encenderMesas(app, f.token);
    const almacen = await almacenInicial(prisma, fx.tenantId);
    const almacenAjeno = await almacenInicial(prisma, otro.tenantId);
    const ajena = await abrirCuenta(
      app,
      otro.token,
      await crearMesa(app, otro.token, almacenAjeno),
      2,
    );
    const propia = await abrirCuenta(app, fx.token, await crearMesa(app, fx.token, almacen), 2);

    await http()
      .get(`/restaurant/orders/${ajena}/lookup`)
      .query({ q: "a" })
      .set("Authorization", bearer(fx.token))
      .expect(404);
    await http()
      .get(`/restaurant/orders/${randomUUID()}/lookup`)
      .query({ q: "a" })
      .set("Authorization", bearer(fx.token))
      .expect(404);
    await http()
      .get(`/restaurant/orders/${propia}/lookup`)
      .set("Authorization", bearer(fx.token))
      .expect(400);

    const soloVer = tokens.signAccessToken({
      sub: fx.userId,
      tenantId: fx.tenantId,
      permissions: ["restaurant:read"],
      locale: "es",
    });
    await http()
      .get(`/restaurant/orders/${propia}/lookup`)
      .query({ q: "a" })
      .set("Authorization", bearer(soloVer))
      .expect(403);

    // Una cuenta cerrada ya no se pide: buscar para ella no tiene sentido.
    await http()
      .post(`/restaurant/orders/${propia}/cancel`)
      .set("Authorization", bearer(fx.token))
      .send({ reason: "prueba" })
      .expect(200);
    await http()
      .get(`/restaurant/orders/${propia}/lookup`)
      .query({ q: "a" })
      .set("Authorization", bearer(fx.token))
      .expect(409);
  });
});
