import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { ageFromBirthDate, localCalendarDate } from "@sellpoint/shared";
import request from "supertest";
import type { App } from "supertest/types";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/infrastructure/prisma/prisma.service";
import { MAILER } from "../../src/modules/mail/mailer.port";
import { NoopMailer } from "../../src/modules/mail/noop.mailer";
import { BILLING_TEST_PASSWORD, bearer, type TenantFixture } from "./support/billing-scenario";
import { adminDePlataforma, consultorio, usuarioConRol } from "./support/medical-clinic-scenario";
import { startTestApp } from "./support/start-test-app";

/**
 * F9-CLINIC-19 — el ciclo del expediente de punta a punta.
 *
 * Turno de Recepción → búsqueda por número → expediente HCL-000001 con
 * encabezado completo → tres secciones → 29 + 3 → SEGUNDA visita con Datos
 * Generales copiados → cerrar → 409. Y quien no tiene `:attend` no lee nada.
 */
describe("Consultorio Médico — expediente (F9-CLINIC-19)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TenantFixture;
  let negocio: TenantFixture;
  let viewerToken: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useClass(NoopMailer)
      .compile();
    app = moduleFixture.createNestApplication();
    await startTestApp(app);
    prisma = app.get(PrismaService);
    admin = await adminDePlataforma(app, prisma, "record-admin");
    negocio = await consultorio(app, prisma, "record", admin);
    viewerToken = await usuarioConRol(app, negocio, "viewer", "record-viewer");
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (token: string, url: string) =>
    request(app.getHttpServer()).get(url).set("Authorization", bearer(token));
  const post = (token: string, url: string, body: object = {}) =>
    request(app.getHttpServer()).post(url).set("Authorization", bearer(token)).send(body);
  const put = (token: string, url: string, body: object) =>
    request(app.getHttpServer()).put(url).set("Authorization", bearer(token)).send(body);

  it("del turno al expediente, con secciones, segunda visita y cierre", async () => {
    // Paciente nuevo desde el consultorio (delega en Recepción).
    const paciente = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "Ana",
      lastName: "Pérez",
      secondLastName: "Luna",
      birthDate: "1990-09-03",
    }).expect(201);
    const customerId = (paciente.body as { id: string }).id;

    // El turno de Recepción de hoy, y la búsqueda por su número.
    const turno = await post(negocio.token, "/reception/turns", { customerId }).expect(201);
    const { id: turnId, number } = turno.body as { id: string; number: number };
    const busqueda = await get(
      negocio.token,
      `/medical-clinic/patients/search?mode=turn&q=${number}`,
    ).expect(200);
    expect(busqueda.body).toHaveLength(1);
    expect(busqueda.body[0]).toMatchObject({
      customerId,
      name: "Ana Pérez Luna",
      turnNumber: number,
      lastRecord: null,
    });
    // Por nombre también, y el turno de un número inexistente es 404.
    const porNombre = await get(
      negocio.token,
      "/medical-clinic/patients/search?mode=name&q=luna",
    ).expect(200);
    expect((porNombre.body as { customerId: string }[]).map((p) => p.customerId)).toContain(
      customerId,
    );
    await get(negocio.token, "/medical-clinic/patients/search?mode=turn&q=999").expect(404);

    // El expediente: HCL-000001 con encabezado completo.
    const creado = await post(negocio.token, "/medical-clinic/records", {
      customerId,
      turnId,
    }).expect(201);
    const expediente = creado.body as {
      id: string;
      folio: string;
      status: string;
      turnNumber: number;
      consultationDate: string;
      patient: { name: string; age: number; sex: string | null; birthDate: string };
      doctor: { name: string };
      sections: { key: string; status: string }[];
    };
    const zona = "America/Mexico_City";
    const hoy = localCalendarDate(zona, new Date());
    expect(expediente).toMatchObject({
      folio: "HCL-000001",
      status: "open",
      turnNumber: number,
      consultationDate: hoy,
      patient: {
        name: "Ana Pérez Luna",
        birthDate: "1990-09-03",
        sex: null,
        age: ageFromBirthDate("1990-09-03", hoy),
      },
      doctor: { name: "Ana Pérez" },
    });
    expect(expediente.sections).toHaveLength(22);
    expect(expediente.sections.every((s) => s.status === "pending")).toBe(true);

    // Las tres secciones funcionales.
    const base = `/medical-clinic/records/${expediente.id}`;
    await put(negocio.token, `${base}/sections/general_data`, {
      sex: "F",
      occupation: "Docente",
    }).expect(200);
    await put(negocio.token, `${base}/sections/chief_complaint`, {
      complaint: "Dolor de garganta",
      onsetValue: 3,
      onsetUnit: "days",
    }).expect(200);
    await put(negocio.token, `${base}/sections/current_illness`, {
      narrative: "Inicia hace 3 días…",
    }).expect(200);
    // Una retirada del catálogo (F9-CLINIC-DOC-01) ya no existe: 400, como una
    // desconocida; datos inválidos, 400.
    await put(negocio.token, `${base}/sections/attachments`, {}).expect(400);
    await put(negocio.token, `${base}/sections/no_existe`, {}).expect(400);
    await put(negocio.token, `${base}/sections/general_data`, { sex: "Q" }).expect(400);

    const detalle = await get(negocio.token, base).expect(200);
    const d = detalle.body as typeof expediente;
    expect(d.sections.filter((s) => s.status === "completed").map((s) => s.key)).toEqual([
      "general_data",
      "chief_complaint",
      "current_illness",
    ]);
    expect(d.sections.filter((s) => s.status === "pending")).toHaveLength(19);
    expect(d.patient.sex).toBe("F");

    // SEGUNDA visita: hay que cerrar la de hoy antes (F9-CLINIC-27: un
    // paciente no tiene dos consultas abiertas el mismo día).
    await post(negocio.token, `${base}/close`).expect(200);
    const segunda = await post(negocio.token, "/medical-clinic/records", { customerId }).expect(
      201,
    );
    const s2 = segunda.body as typeof expediente & {
      sections: { key: string; status: string; data: unknown; carriedFrom: unknown }[];
    };
    expect(s2.folio).toBe("HCL-000002");
    expect(s2.patient.sex).toBe("F");
    const generales = s2.sections.find((s) => s.key === "general_data");
    expect(generales).toMatchObject({
      status: "completed",
      data: { sex: "F", occupation: "Docente" },
      // F9-CLINIC-HC-05: heredada, con la seña de la consulta donde se capturó.
      carriedFrom: { recordId: expediente.id, folio: "HCL-000001", consultationDate: hoy },
    });
    expect(s2.sections.find((s) => s.key === "chief_complaint")).toMatchObject({
      status: "pending",
      carriedFrom: null,
    });
    // Guardarla es hacerla suya: la seña se borra.
    const base2 = `/medical-clinic/records/${s2.id}`;
    await put(negocio.token, `${base2}/sections/general_data`, {
      sex: "F",
      occupation: "Docente jubilada",
    }).expect(200);
    const d2 = (await get(negocio.token, base2).expect(200)).body as typeof s2;
    expect(d2.sections.find((s) => s.key === "general_data")).toMatchObject({
      data: { occupation: "Docente jubilada" },
      carriedFrom: null,
    });
    // La búsqueda ya conoce el último expediente.
    const otra = await get(
      negocio.token,
      `/medical-clinic/patients/search?mode=turn&q=${number}`,
    ).expect(200);
    expect(otra.body[0].lastRecord).toMatchObject({ folio: "HCL-000002" });

    // Cerrar es idempotente; después no se escribe.
    const cerrado = await post(negocio.token, `${base}/close`).expect(200);
    expect((cerrado.body as { status: string }).status).toBe("closed");
    await put(negocio.token, `${base}/sections/chief_complaint`, { complaint: "x" }).expect(409);
  });

  it("el turno sin cliente queda ligado Y con nombre en la lista de Recepción", async () => {
    // El caso que Carlos vio roto (2026-09-04): la recepcionista solo da el
    // número y el paciente se registra al iniciar la consulta. La lista de
    // turnos NO lee el cliente vinculado, pinta el snapshot `customer_name`;
    // ligar solo el id la dejaba diciendo «Sin cliente» con el paciente ya
    // adentro. Por eso se asevera contra el LISTADO, no contra la columna.
    const turno = await post(negocio.token, "/reception/turns", {}).expect(201);
    const { id: turnId, number } = turno.body as { id: string; number: number };

    const hallazgo = await get(
      negocio.token,
      `/medical-clinic/patients/search?mode=turn&q=${number}`,
    ).expect(200);
    expect((hallazgo.body as { customerId: string | null }[])[0]).toMatchObject({
      customerId: null,
      turnId,
    });

    const paciente = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "Sin",
      lastName: "Turno",
      secondLastName: "Previo",
    }).expect(201);
    await post(negocio.token, "/medical-clinic/records", {
      customerId: (paciente.body as { id: string }).id,
      turnId,
    }).expect(201);

    const hoy = localCalendarDate("America/Mexico_City", new Date());
    const lista = await get(negocio.token, `/reception/turns?date=${hoy}`).expect(200);
    const fila = (lista.body as { id: string; customerName: string | null; status: string }[]).find(
      (t) => t.id === turnId,
    );
    expect(fila).toMatchObject({ customerName: "Sin Turno Previo", status: "attended" });
  });

  it("el buscador de historias filtra por nombre y por fechas, y el resumen del paciente cuenta y resume (F9-CLINIC-32)", async () => {
    const zona = "America/Mexico_City";
    const hoy = localCalendarDate(zona, new Date());
    // La paciente del test anterior, por su nombre: cada `it` tiene su alcance.
    const ana = await get(negocio.token, "/medical-clinic/patients/search?mode=name&q=luna").expect(
      200,
    );
    const customerId = (ana.body as { customerId: string }[])[0]?.customerId as string;
    // Un segundo paciente con su consulta, para que el filtro tenga a quién dejar fuera.
    const otro = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "Bruno",
      lastName: "Sosa",
    }).expect(201);
    const otroId = (otro.body as { id: string }).id;
    await post(negocio.token, "/medical-clinic/records", { customerId: otroId }).expect(201);

    // Sin filtros: todo, de la más reciente a la más antigua.
    const todas = await get(negocio.token, "/medical-clinic/records").expect(200);
    const filas = (todas.body as { rows: { patientName: string; createdAt: string }[] }).rows;
    expect(filas.length).toBeGreaterThanOrEqual(3);
    expect(filas[0]?.patientName).toBe("Bruno Sosa");
    for (let i = 1; i < filas.length; i += 1) {
      expect((filas[i - 1]?.createdAt ?? "") >= (filas[i]?.createdAt ?? "")).toBe(true);
    }

    // Por nombre: parcial y sin distinguir mayúsculas.
    const porNombre = await get(negocio.token, "/medical-clinic/records?query=LUNA").expect(200);
    const nombres = (porNombre.body as { rows: { patientName: string }[] }).rows.map(
      (r) => r.patientName,
    );
    expect(nombres.length).toBeGreaterThan(0);
    expect(nombres.every((n) => n === "Ana Pérez Luna")).toBe(true);

    // Por fechas: hoy trae las de hoy; un rango pasado no trae nada.
    const deHoy = await get(negocio.token, `/medical-clinic/records?from=${hoy}&to=${hoy}`).expect(
      200,
    );
    expect((deHoy.body as { total: number }).total).toBeGreaterThanOrEqual(3);
    const pasado = await get(
      negocio.token,
      "/medical-clinic/records?from=2020-01-01&to=2020-01-31",
    ).expect(200);
    expect((pasado.body as { total: number }).total).toBe(0);
    // Un rango al revés rebota.
    await get(negocio.token, `/medical-clinic/records?from=${hoy}&to=2020-01-01`).expect(400);

    // El resumen del paciente: persona + Datos Generales de la última visita + conteo.
    const resumen = await get(negocio.token, `/medical-clinic/patients/${customerId}`).expect(200);
    expect(resumen.body).toMatchObject({
      customerId,
      name: "Ana Pérez Luna",
      birthDate: "1990-09-03",
      generalData: { sex: "F", occupation: "Docente jubilada" },
      recordCount: 2,
      // La segunda visita sigue abierta (el `it` anterior cerró la primera).
      lastRecord: { folio: "HCL-000002", status: "open", lockReason: null },
    });
    // Uno sin consultas: conteo cero y sin Datos Generales.
    const sinNada = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "Nadie",
      lastName: "Aún",
    }).expect(201);
    const vacio = await get(
      negocio.token,
      `/medical-clinic/patients/${(sinNada.body as { id: string }).id}`,
    ).expect(200);
    expect(vacio.body).toMatchObject({ recordCount: 0, generalData: null, lastRecord: null });
    // Un paciente ajeno no existe, y `search` sigue siendo la búsqueda.
    await get(
      negocio.token,
      "/medical-clinic/patients/00000000-0000-0000-0000-000000000000",
    ).expect(404);
    await get(viewerToken, `/medical-clinic/patients/${customerId}`).expect(403);
  });

  it("F1-NAME-02: un nombre larguísimo NO revienta el alta — el snapshot se corta en 200", async () => {
    // `medical_clinic_records.patient_name` es VARCHAR(200). Antes el alta
    // mandaba el nombre entero y Postgres rechazaba la fila; el `.slice(200)`
    // vive en quien guarda, nunca dentro de `fullName`.
    const largo = await post(negocio.token, "/medical-clinic/patients", {
      firstName: "A".repeat(100),
      lastName: "B".repeat(100),
      secondLastName: "C".repeat(100),
      birthDate: "1990-09-03",
    }).expect(201);
    const creado = await post(negocio.token, "/medical-clinic/records", {
      customerId: (largo.body as { id: string }).id,
    }).expect(201);

    const lista = await get(negocio.token, "/medical-clinic/records").expect(200);
    const fila = (lista.body as { rows: { id: string; patientName: string }[] }).rows.find(
      (r) => r.id === (creado.body as { id: string }).id,
    );
    expect(fila?.patientName).toHaveLength(200);
    // El nombre COMPLETO sigue viviendo en el cliente, sin cortar.
    expect((largo.body as { firstName: string }).firstName).toHaveLength(100);
  });

  it("sin :attend no se lee ni se busca nada del consultorio", async () => {
    await get(viewerToken, "/medical-clinic/records").expect(403);
    await get(viewerToken, "/medical-clinic/patients/search?mode=name&q=ana").expect(403);
    await post(viewerToken, "/medical-clinic/records", {
      customerId: "00000000-0000-0000-0000-000000000000",
    }).expect(403);
    await get(viewerToken, "/medical-clinic/stock-search?q=para").expect(403);
  });

  /**
   * F10-SEC2-30 (r1-1) — los expedientes son del médico y del administrador. El
   * Encargado los abre solo si el administrador le da el permiso.
   */
  it("el Médico entra a los expedientes; el Encargado no, hasta que el administrador le da el permiso", async () => {
    const doctorToken = await usuarioConRol(app, negocio, "doctor", "record-doctor");
    await get(doctorToken, "/medical-clinic/records").expect(200);
    await get(doctorToken, "/medical-clinic/patients/search?mode=name&q=ana").expect(200);
    // El Médico no lleva la caja ni el catálogo del negocio.
    await get(doctorToken, "/users").expect(403);

    const managerToken = await usuarioConRol(app, negocio, "manager", "record-manager");
    await get(managerToken, "/medical-clinic/records").expect(403);
    await get(managerToken, "/medical-clinic/patients/search?mode=name&q=ana").expect(403);
    // Sí conserva el catálogo de estudios: precios, no datos de salud.
    await get(managerToken, "/medical-clinic/lab-studies").expect(200);

    const roles = (await get(negocio.token, "/roles").expect(200)).body as {
      id: string;
      systemKey: string | null;
      permissionCodes: string[];
    }[];
    const manager = roles.find((r) => r.systemKey === "manager");
    await request(app.getHttpServer())
      .patch(`/roles/${manager?.id}`)
      .set("Authorization", bearer(negocio.token))
      .send({ permissionCodes: [...(manager?.permissionCodes ?? []), "medical_clinic:attend"] })
      .expect(200);
    // Cambiar los permisos de un rol vence las sesiones del negocio.
    const again = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ email: negocio.email, password: BILLING_TEST_PASSWORD })
      .expect(200);
    negocio.token = (again.body as { accessToken: string }).accessToken;
    const allowedToken = await usuarioConRol(app, negocio, "manager", "record-manager-ok");
    await get(allowedToken, "/medical-clinic/records").expect(200);
  });

  it("no se borra a un paciente con historia clínica (409), y sin ella sí", async () => {
    const nuevo = async (firstName: string) =>
      (
        await post(negocio.token, "/medical-clinic/patients", {
          firstName,
          lastName: "Borrable",
          birthDate: "1980-01-05",
        }).expect(201)
      ).body as { id: string };
    const borrar = (id: string) =>
      request(app.getHttpServer())
        .delete(`/reception/customers/${id}`)
        .set("Authorization", bearer(negocio.token));

    const conHistoria = await nuevo("Con");
    await post(negocio.token, "/medical-clinic/records", { customerId: conHistoria.id }).expect(
      201,
    );
    const rechazo = await borrar(conHistoria.id).expect(409);
    expect((rechazo.body as { message: string }).message).toMatch(/historia/i);
    await get(negocio.token, `/medical-clinic/patients/${conHistoria.id}`).expect(200);

    const sinHistoria = await nuevo("Sin");
    const hecho = await borrar(sinHistoria.id);
    expect([200, 204]).toContain(hecho.status);
  });

  it("un paciente ajeno no existe para este negocio (404)", async () => {
    await post(negocio.token, "/medical-clinic/records", {
      customerId: "00000000-0000-0000-0000-000000000000",
    }).expect(404);
  });
});
