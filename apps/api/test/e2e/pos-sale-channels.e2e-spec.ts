import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { bearer, registerTenant, type TenantFixture } from "./support/billing-scenario";
import { usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F10-CHANNEL-03 — el catálogo de canales de venta por HTTP: quién lee y
 * quién escribe (invariante 7). Leer lo puede quien vende; cambiarlos, solo
 * quien tiene `tenants:manage`. Las reglas del catálogo (por omisión único,
 * tope, en uso) las fija `sale-channels.service.integration.spec.ts`.
 */
describe("canales de venta: el catálogo (F10-CHANNEL-03)", () => {
  let app: INestApplication<App>;
  let duena: TenantFixture;
  let cajero: string;
  let mostrador: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(new NoopMailer())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await startTestApp(app);

    duena = await registerTenant(app, "channels");
    cajero = await usuarioConRol(app, duena, "seller", "channels-cajero");
  });

  afterAll(async () => {
    await app.close();
  });

  it("la dueña da de alta un canal: 201 con el contrato completo", async () => {
    const res = await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .send({ name: "  Mostrador ", kind: "counter", isDefault: true })
      .expect(201);

    expect(res.body).toEqual({
      id: expect.any(String),
      name: "Mostrador",
      kind: "counter",
      defaultPaymentMethod: null,
      isDefault: true,
      isActive: true,
      sortOrder: 10,
    });
    mostrador = (res.body as { id: string }).id;
  });

  it("un cuerpo fuera del contrato es 400 y no da de alta nada", async () => {
    await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .send({ name: "Rappi", kind: "rappi" })
      .expect(400);
    const lista = await http()
      .get("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .expect(200);
    expect((lista.body as { name: string }[]).map((c) => c.name)).toEqual(["Mostrador"]);
  });

  it("el cajero LEE los canales (200), también solo los activos", async () => {
    const todos = await http()
      .get("/pos/sale-channels")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect((todos.body as { id: string }[]).map((c) => c.id)).toEqual([mostrador]);

    const activos = await http()
      .get("/pos/sale-channels?active=true")
      .set("Authorization", bearer(cajero))
      .expect(200);
    expect((activos.body as { id: string }[]).map((c) => c.id)).toEqual([mostrador]);
  });

  it("sin `tenants:manage`, el cajero no crea, no edita ni borra: 403 y nada cambia", async () => {
    await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(cajero))
      .send({ name: "Uber Eats", kind: "delivery_app" })
      .expect(403);
    await http()
      .patch(`/pos/sale-channels/${mostrador}`)
      .set("Authorization", bearer(cajero))
      .send({ name: "Caja" })
      .expect(403);
    await http()
      .delete(`/pos/sale-channels/${mostrador}`)
      .set("Authorization", bearer(cajero))
      .expect(403);

    const lista = await http()
      .get("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .expect(200);
    expect(lista.body).toEqual([expect.objectContaining({ id: mostrador, name: "Mostrador" })]);
  });

  it("la dueña edita y borra uno sin uso (204); el borrado ya no se lista", async () => {
    const app2 = await http()
      .post("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .send({ name: "Uber Eats", kind: "delivery_app", defaultPaymentMethod: "transfer" })
      .expect(201);
    const id = (app2.body as { id: string }).id;

    const editado = await http()
      .patch(`/pos/sale-channels/${id}`)
      .set("Authorization", bearer(duena.token))
      .send({ defaultPaymentMethod: null })
      .expect(200);
    expect(editado.body).toMatchObject({ id, defaultPaymentMethod: null });

    await http()
      .delete(`/pos/sale-channels/${id}`)
      .set("Authorization", bearer(duena.token))
      .expect(204);
    const lista = await http()
      .get("/pos/sale-channels")
      .set("Authorization", bearer(duena.token))
      .expect(200);
    expect((lista.body as { id: string }[]).map((c) => c.id)).toEqual([mostrador]);
  });
});
