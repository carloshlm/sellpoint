import { ConfigService } from "@nestjs/config";
import { localCalendarDate } from "@sellpoint/shared";
import type { Env } from "../../config/env.schema";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { MedicalOrdersService } from "./medical-orders.service";
import { SectionsService } from "./sections.service";

/**
 * Integration (Postgres real) — F10-SEC2-30: un expediente cerrado no cambia
 * (NOM-004), ni por una carrera ni desde la conexión de la aplicación.
 *
 *  - Las CARRERAS: el cierre (o el cobro) está a medio confirmar en otra
 *    conexión cuando el médico guarda. Sin el candado de la fila, la captura
 *    leía «abierto» y se guardaba DESPUÉS del cierre.
 *  - La BASE: aunque el código se equivoque, el rol de la aplicación no puede
 *    tocar las secciones ni el encabezado de un cerrado, ni borrar
 *    expedientes u órdenes.
 */
const META = { ip: "127.0.0.1", userAgent: "jest" };
const ZONA = "America/Mexico_City";

describe("un expediente cerrado no cambia (F10-SEC2-30)", () => {
  let prisma: PrismaService;
  let sections: SectionsService;
  let orders: MedicalOrdersService;
  let tenantId: string;
  let doctorId: string;
  let estudioId: string;
  let folio = 0;
  const stamp = Date.now();
  const user = () => ({ userId: doctorId, tenantId, permissions: [], locale: "es" as const });

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    sections = new SectionsService(prisma, audit as never);
    orders = new MedicalOrdersService(
      prisma,
      audit as never,
      {} as never,
      // Sin venta: la orden no necesita almacén ni cotización.
      { leer: jest.fn().mockResolvedValue({ sellsLabStudies: false }) } as never,
    );
    tenantId = (await prisma.tenant.create({ data: { name: `Cerrado ${stamp}`, timezone: ZONA } }))
      .id;
    await prisma.withTenantContext(tenantId, async (tx) => {
      doctorId = (
        await tx.user.create({
          data: {
            tenantId,
            email: `dr-cerrado-${stamp}@example.com`,
            firstName: "Rosa",
            lastName: "Luna",
          },
        })
      ).id;
      estudioId = (
        await tx.medicalClinicLabStudy.create({
          data: { tenantId, code: "BH", name: "Biometría hemática", price: "180" },
        })
      ).id;
    });
  });

  afterAll(async () => {
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { suspendedAt: new Date(), suspendedReason: "fin del spec" },
    });
    // De paso: la purga sigue pudiendo borrar un negocio con expedientes cerrados.
    await prisma.$queryRaw`SELECT purge_tenant(${tenantId}::uuid)`;
    expect(await prisma.medicalClinicRecord.count({ where: { tenantId } })).toBe(0);
    await prisma.onModuleDestroy();
  });

  /** Un expediente de HOY con su motivo de consulta; `cerrado` lo cierra después de capturarlo. */
  const expediente = (cerrado = false) =>
    prisma.withTenantContext(tenantId, async (tx) => {
      folio += 1;
      const { id } = await tx.medicalClinicRecord.create({
        data: {
          tenantId,
          folio: `HCL-${String(folio).padStart(6, "0")}`,
          patientName: "Ana Pérez",
          doctorUserId: doctorId,
          consultationDate: new Date(localCalendarDate(ZONA, new Date())),
        },
      });
      await tx.medicalClinicRecordSection.create({
        data: { tenantId, recordId: id, sectionKey: "chief_complaint", data: { complaint: "Tos" } },
      });
      if (cerrado) {
        await tx.medicalClinicRecord.update({ where: { id }, data: cierre() });
      }
      return id;
    });
  const cierre = () => ({ status: "closed", closedAt: new Date(), closedBy: doctorId });

  /**
   * Otra conexión hace `escribir` y tarda en confirmar; mientras, corre
   * `accion`. Devuelve cómo terminó la acción.
   */
  const enCarrera = async (
    escribir: (tx: Prisma.TransactionClient) => Promise<unknown>,
    accion: () => Promise<unknown>,
  ): Promise<unknown> => {
    let escrito: () => void = () => {};
    const yaEscribio = new Promise<void>((resolve) => {
      escrito = resolve;
    });
    const otra = prisma.withTenantContext(tenantId, async (tx) => {
      await escribir(tx);
      escrito();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await yaEscribio;
    const resultado = await accion().then(
      () => "se guardó",
      (error: { response?: { message?: string } }) => error.response?.message ?? String(error),
    );
    await otra;
    return resultado;
  };

  it("guardar una sección mientras otra persona cierra el expediente → 409, y nada se escribe después del cierre", async () => {
    const id = await expediente();
    const resultado = await enCarrera(
      (tx) => tx.medicalClinicRecord.update({ where: { id }, data: cierre() }),
      () => sections.save(user(), id, "chief_complaint", { complaint: "Otra cosa" }, META),
    );
    expect(resultado).toBe("medical_clinic.record_closed");
    const seccion = await prisma.withTenantContext(tenantId, (tx) =>
      tx.medicalClinicRecordSection.findFirstOrThrow({ where: { recordId: id } }),
    );
    expect(seccion.data).toEqual({ complaint: "Tos" });
  });

  it("emitir una orden mientras se cierra el expediente → 409, sin orden ni folio", async () => {
    const id = await expediente();
    const resultado = await enCarrera(
      (tx) => tx.medicalClinicRecord.update({ where: { id }, data: cierre() }),
      () =>
        orders.create(
          user(),
          id,
          { kind: "lab_order", lines: [{ labStudyId: estudioId, quantity: 1 }] } as never,
          META,
        ),
    );
    expect(resultado).toBe("medical_clinic.record_closed");
    expect(
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.medicalClinicOrder.count({ where: { recordId: id } }),
      ),
    ).toBe(0);
  });

  it("cancelar una orden mientras la caja la cobra → 409, y la orden sigue emitida", async () => {
    const id = await expediente();
    const { orderId, quoteId } = await prisma.withTenantContext(tenantId, async (tx) => {
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: `C${folio}`, name: `Centro ${folio}` },
      });
      const cotizacion = await tx.quote.create({
        data: {
          tenantId,
          folio: `COT-${String(folio).padStart(6, "0")}`,
          warehouseId: almacen.id,
          total: "180",
          createdBy: doctorId,
        },
      });
      const orden = await tx.medicalClinicOrder.create({
        data: {
          tenantId,
          recordId: id,
          kind: "lab_order",
          folio: cotizacion.folio,
          quoteId: cotizacion.id,
          createdBy: doctorId,
        },
      });
      return { orderId: orden.id, quoteId: cotizacion.id };
    });
    const resultado = await enCarrera(
      (tx) =>
        tx.quote.update({
          where: { id: quoteId },
          data: { status: "loaded", loadedAt: new Date() },
        }),
      () => orders.cancel(user(), orderId, META),
    );
    expect(resultado).toBe("medical_clinic.order_already_charged");
    const orden = await prisma.withTenantContext(tenantId, (tx) =>
      tx.medicalClinicOrder.findUniqueOrThrow({ where: { id: orderId } }),
    );
    expect(orden.status).toBe("issued");
  });

  describe("la base lo impide aunque el código falle", () => {
    /** Con el rol REAL de la aplicación y el negocio puesto. */
    const comoApp = (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}::text, true)`;
        return fn(tx);
      });

    it("una sección de un expediente cerrado no se cambia, no se borra y no se agrega otra", async () => {
      const id = await expediente(true);
      await expect(
        comoApp((tx) =>
          tx.medicalClinicRecordSection.updateMany({
            where: { recordId: id },
            data: { data: { complaint: "Otra cosa" } },
          }),
        ),
      ).rejects.toThrow(/cerrad/);
      await expect(
        comoApp((tx) => tx.medicalClinicRecordSection.deleteMany({ where: { recordId: id } })),
      ).rejects.toThrow(/cerrad/);
      await expect(
        comoApp((tx) =>
          tx.medicalClinicRecordSection.create({
            data: { tenantId, recordId: id, sectionKey: "diagnoses", data: { x: 1 } },
          }),
        ),
      ).rejects.toThrow(/cerrad/);
    });

    it("tampoco se mete en un cerrado una sección que era de otro expediente", async () => {
      const cerrado = await expediente(true);
      const abierto = await expediente();
      await expect(
        comoApp((tx) =>
          tx.medicalClinicRecordSection.updateMany({
            where: { recordId: abierto },
            data: { recordId: cerrado, sectionKey: "diagnoses" },
          }),
        ),
      ).rejects.toThrow(/cerrad/);
    });

    it("el encabezado de un cerrado no se reabre ni se cambia", async () => {
      const id = await expediente(true);
      for (const data of [
        { status: "open", closedAt: null, closedBy: null },
        { patientName: "Otra persona" },
        { consultationDate: new Date("2020-01-01") },
      ]) {
        await expect(
          comoApp((tx) => tx.medicalClinicRecord.updateMany({ where: { id }, data })),
        ).rejects.toThrow(/cerrad/);
      }
    });

    it("un expediente ABIERTO se captura, se corrige y se cierra como siempre", async () => {
      const id = await expediente();
      await comoApp((tx) =>
        tx.medicalClinicRecordSection.updateMany({
          where: { recordId: id },
          data: { data: { complaint: "Tos seca" } },
        }),
      );
      await comoApp((tx) => tx.medicalClinicRecordSection.deleteMany({ where: { recordId: id } }));
      await comoApp((tx) => tx.medicalClinicRecord.updateMany({ where: { id }, data: cierre() }));
      const fila = await prisma.withTenantContext(tenantId, (tx) =>
        tx.medicalClinicRecord.findUniqueOrThrow({ where: { id } }),
      );
      expect(fila.status).toBe("closed");
    });

    it("la aplicación no puede borrar expedientes, órdenes ni sus renglones", async () => {
      const id = await expediente();
      await expect(
        comoApp((tx) => tx.medicalClinicRecord.deleteMany({ where: { id } })),
      ).rejects.toThrow(/permission denied/);
      await expect(
        comoApp((tx) => tx.medicalClinicOrder.deleteMany({ where: { recordId: id } })),
      ).rejects.toThrow(/permission denied/);
      await expect(comoApp((tx) => tx.medicalClinicOrderLine.deleteMany({}))).rejects.toThrow(
        /permission denied/,
      );
    });

    it("lo que dice una orden emitida no cambia, ni con el expediente abierto: solo se cancela", async () => {
      const id = await expediente();
      const deLaOrden = { recordId: id };
      for (const data of [
        { diagnosis: "Otro" },
        { indications: "Otras" },
        { folio: "ORM-999999" },
        { recordId: id },
      ]) {
        await expect(
          comoApp((tx) => tx.medicalClinicOrder.updateMany({ where: deLaOrden, data })),
        ).rejects.toThrow(/permission denied/);
      }
      for (const data of [{ dosage: "Otra" }, { quantity: 9 }, { description: "Otro" }]) {
        await expect(
          comoApp((tx) => tx.medicalClinicOrderLine.updateMany({ data })),
        ).rejects.toThrow(/permission denied/);
      }
      await expect(
        comoApp((tx) =>
          tx.medicalClinicOrder.updateMany({
            where: deLaOrden,
            data: { status: "canceled", canceledAt: new Date(), canceledBy: null },
          }),
        ),
      ).resolves.toEqual({ count: 0 });
    });

    it("quitar el turno de un expediente cerrado sigue pudiéndose: es un enlace, no lo que dice", async () => {
      const id = await expediente();
      const turnId = await prisma.withTenantContext(tenantId, async (tx) => {
        const turno = await tx.receptionTurn.create({
          data: {
            tenantId,
            number: folio,
            businessDate: new Date(localCalendarDate(ZONA, new Date())),
          },
        });
        await tx.medicalClinicRecord.update({
          where: { id },
          data: { turnId: turno.id, ...cierre() },
        });
        return turno.id;
      });
      await prisma.withTenantContext(tenantId, (tx) =>
        tx.receptionTurn.delete({ where: { id: turnId } }),
      );
      const fila = await prisma.withTenantContext(tenantId, (tx) =>
        tx.medicalClinicRecord.findUniqueOrThrow({ where: { id } }),
      );
      expect(fila).toMatchObject({ turnId: null, status: "closed" });
    });
  });
});
