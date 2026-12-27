import { RecordsService } from "./records.service";

jest.mock("../inventory/folio", () => ({
  nextFolio: jest.fn().mockResolvedValue("HCL-000001"),
}));

/**
 * F9-CLINIC-10/12 — UN expediente por visita, con copy-forward de Datos
 * Generales y el estado de las 22 secciones derivado (existe fila ⇔
 * Completado). Cerrar es idempotente.
 */
const TENANT = "11111111-1111-1111-1111-111111111111";
const USER = { userId: "dr-1", tenantId: TENANT, permissions: [], locale: "es" as const };
const META = { ip: "127.0.0.1", userAgent: "jest" };
const CDMX = "America/Mexico_City";
type Mock = jest.Mock;

const cliente = {
  id: "c-1",
  firstName: "Ana",
  lastName: "Pérez",
  secondLastName: "Luna",
  birthDate: new Date("1990-09-03"),
};

const expediente = (extra: Record<string, unknown> = {}) => ({
  id: "r-1",
  tenantId: TENANT,
  folio: "HCL-000001",
  patientCustomerId: "c-1",
  patientName: "Ana Pérez Luna",
  patientBirthDate: new Date("1990-09-03"),
  patientSex: null,
  turnId: null,
  turnNumber: null,
  doctorUserId: "dr-1",
  consultationDate: new Date("2026-09-03"),
  status: "open",
  closedAt: null,
  closedBy: null,
  createdAt: new Date("2026-09-03T15:00:00.000Z"),
  updatedAt: new Date("2026-09-03T15:00:00.000Z"),
  doctor: { id: "dr-1", firstName: "Gregorio", lastName: "House" },
  sections: [],
  orders: [],
  ...extra,
});

describe("RecordsService (F9-CLINIC-10/12)", () => {
  /** Lo que devuelve cada consulta del servicio; cada test los ajusta. */
  let abiertoHoy: { id: string; folio: string } | null;
  let anterior: ReturnType<typeof expediente> | null;
  let cargado: ReturnType<typeof expediente>;
  let tx: {
    customer: { findFirst: Mock };
    receptionTurn: { findFirst: Mock; updateMany: Mock };
    medicalClinicRecord: {
      findFirst: Mock;
      create: Mock;
      updateMany: Mock;
      findMany: Mock;
      count: Mock;
    };
    medicalClinicRecordSection: { create: Mock; findMany: Mock };
    tenant: { findUniqueOrThrow: Mock };
  };
  let prisma: { withTenantContext: Mock; tenant: { findUnique: Mock } };
  let audit: { record: Mock };
  let service: RecordsService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-09-03T15:00:00.000Z"));
    abiertoHoy = null;
    anterior = null;
    cargado = expediente();
    tx = {
      customer: { findFirst: jest.fn().mockResolvedValue(cliente) },
      receptionTurn: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      medicalClinicRecord: {
        // Por FORMA de la consulta, no por orden: `consultationDate` es la del
        // abierto de hoy (F9-CLINIC-27), `id` la de cargar, y el resto el
        // expediente anterior del copy-forward.
        findFirst: jest.fn().mockImplementation(({ where }) => {
          if (where.consultationDate !== undefined) return Promise.resolve(abiertoHoy);
          if (where.id !== undefined) return Promise.resolve(cargado);
          return Promise.resolve(anterior);
        }),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve(expediente(data))),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([expediente()]),
        count: jest.fn().mockResolvedValue(1),
      },
      medicalClinicRecordSection: {
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "s-1", ...data })),
        findMany: jest.fn().mockResolvedValue([]),
      },
      // El día del negocio se lee DENTRO de la tx: el candado y la escritura
      // tienen que ver la misma zona horaria.
      tenant: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: CDMX }) },
    };
    prisma = {
      withTenantContext: jest.fn((_t: string, fn: (t: typeof tx) => unknown) => fn(tx)),
      tenant: { findUnique: jest.fn().mockResolvedValue({ timezone: CDMX }) },
    };
    audit = { record: jest.fn() };
    // biome-ignore lint/suspicious/noExplicitAny: mocks parciales a propósito
    service = new RecordsService(prisma as any, audit as any);
  });

  afterEach(() => jest.useRealTimers());

  describe("crear", () => {
    it("el primer expediente nace con snapshots, el día del negocio, sin Datos Generales ni sexo", async () => {
      await service.create(USER, { customerId: "c-1" }, META);
      const data = tx.medicalClinicRecord.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        tenantId: TENANT,
        folio: "HCL-000001",
        patientCustomerId: "c-1",
        patientName: "Ana Pérez Luna",
        doctorUserId: "dr-1",
        patientSex: null,
      });
      expect(data.consultationDate.toISOString().slice(0, 10)).toBe("2026-09-03");
      expect(tx.medicalClinicRecordSection.create).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "medical_clinic.record.create",
          resourceType: "medical_record",
        }),
      );
    });

    /**
     * F9-CLINIC-HC-05 — el segundo hereda las secciones de nivel PACIENTE con
     * la seña de dónde vienen. El mock devuelve lo que devolvería la base con
     * el `where` por claves: solo las heredables.
     */
    it("el segundo copia las secciones del paciente con su origen y proyecta el sexo", async () => {
      anterior = expediente({
        id: "r-0",
        folio: "HCL-000000",
        sections: [
          {
            sectionKey: "general_data",
            data: { sex: "F", occupation: "Docente" },
            sourceRecordId: null,
          },
          // Esta ya venía heredada de más atrás: la seña se conserva.
          { sectionKey: "allergies", data: { negated: true }, sourceRecordId: "r-00" },
          // Vacía: no se arrastra una fila sin datos.
          { sectionKey: "family_history", data: {}, sourceRecordId: null },
        ],
      });
      await service.create(USER, { customerId: "c-1" }, META);

      expect(tx.medicalClinicRecord.create.mock.calls[0][0].data.patientSex).toBe("F");
      const where = tx.medicalClinicRecord.findFirst.mock.calls.find(
        (c) => c[0].where.consultationDate === undefined && c[0].where.id === undefined,
      )?.[0];
      expect(where.include.sections.where.sectionKey.in).toEqual([
        "general_data",
        "family_history",
        "pathological_history",
        "non_pathological_history",
        "gyneco_obstetric_history",
        "allergies",
        "current_medications",
      ]);
      expect(tx.medicalClinicRecordSection.create).toHaveBeenCalledTimes(2);
      expect(tx.medicalClinicRecordSection.create.mock.calls[0][0].data).toMatchObject({
        sectionKey: "general_data",
        data: { sex: "F", occupation: "Docente" },
        sourceRecordId: "r-0",
      });
      expect(tx.medicalClinicRecordSection.create.mock.calls[1][0].data).toMatchObject({
        sectionKey: "allergies",
        sourceRecordId: "r-00",
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          after: expect.objectContaining({
            copiedFrom: "HCL-000000",
            copiedSections: ["general_data", "allergies"],
          }),
        }),
      );
    });

    it("con turno, guarda el número como snapshot; un paciente ajeno es 404", async () => {
      tx.receptionTurn.findFirst.mockResolvedValue({ id: "t-1", number: 7 });
      await service.create(USER, { customerId: "c-1", turnId: "t-1" }, META);
      expect(tx.medicalClinicRecord.create.mock.calls[0][0].data).toMatchObject({
        turnId: "t-1",
        turnNumber: 7,
      });

      tx.customer.findFirst.mockResolvedValue(null);
      await expect(service.create(USER, { customerId: "ajeno" }, META)).rejects.toMatchObject({
        response: { message: "medical_clinic.patient_not_found" },
      });
    });
  });

  describe("detalle y cierre", () => {
    // Acá no hay «expediente anterior» que buscar: la primera lectura ya es el detalle.
    beforeEach(() => {
      tx.medicalClinicRecord.findFirst.mockReset().mockResolvedValue(expediente());
    });

    it("recién creado: 22 secciones pendientes, edad contra la fecha de consulta, médico con nombre", async () => {
      const d = await service.detail(USER, "r-1");
      expect(d.sections).toHaveLength(22);
      expect(d.sections.every((s) => s.status === "pending")).toBe(true);
      expect(d.sections[0]).toMatchObject({
        key: "general_data",
        group: "interrogation",
        functional: true,
      });
      expect(d.patient).toMatchObject({ name: "Ana Pérez Luna", age: 36, sex: null });
      expect(d.doctor).toEqual({ id: "dr-1", name: "Gregorio House" });
      expect(d.status).toBe("open");
    });

    it("una sección con origen dice de qué consulta viene; sin origen, null", async () => {
      tx.medicalClinicRecord.findFirst.mockResolvedValue(
        expediente({
          sections: [
            {
              sectionKey: "allergies",
              data: { negated: true },
              updatedAt: new Date("2026-09-03T15:00:00.000Z"),
              source: { id: "r-0", folio: "HCL-000000", consultationDate: new Date("2026-08-01") },
            },
            {
              sectionKey: "general_data",
              data: { sex: "F" },
              updatedAt: new Date("2026-09-03T15:00:00.000Z"),
              source: null,
            },
          ],
        }),
      );
      const d = await service.detail(USER, "r-1");
      expect(d.sections.find((s) => s.key === "allergies")?.carriedFrom).toEqual({
        recordId: "r-0",
        folio: "HCL-000000",
        consultationDate: "2026-08-01",
      });
      expect(d.sections.find((s) => s.key === "general_data")?.carriedFrom).toBeNull();
    });

    it("con Motivo de Consulta guardado: 21 pendientes y 1 completada, con sus datos", async () => {
      tx.medicalClinicRecord.findFirst.mockResolvedValue(
        expediente({
          sections: [
            { sectionKey: "chief_complaint", data: { complaint: "Dolor" }, updatedAt: new Date() },
          ],
        }),
      );
      const d = await service.detail(USER, "r-1");
      expect(d.sections.filter((s) => s.status === "completed").map((s) => s.key)).toEqual([
        "chief_complaint",
      ]);
      expect(d.sections.find((s) => s.key === "chief_complaint")?.data).toEqual({
        complaint: "Dolor",
      });
      expect(d.sections.filter((s) => s.status === "pending")).toHaveLength(21);
    });

    it("cerrar es idempotente: la segunda vez no falla y devuelve el mismo estado", async () => {
      await service.close(USER, "r-1", META);
      expect(tx.medicalClinicRecord.updateMany.mock.calls[0][0].where).toMatchObject({
        id: "r-1",
        tenantId: TENANT,
        status: "open",
      });
      tx.medicalClinicRecord.updateMany.mockResolvedValue({ count: 0 });
      tx.medicalClinicRecord.findFirst.mockResolvedValue(
        expediente({ status: "closed", closedAt: new Date() }),
      );
      await expect(service.close(USER, "r-1", META)).resolves.toMatchObject({ status: "closed" });
    });
  });

  /**
   * F9-CLINIC-27 — una consulta abierta HOY se continúa, no se duplica: el
   * folio se pide antes de mirar (bloquea la serie y serializa la carrera).
   */
  describe("no duplicar la consulta del día", () => {
    it("con una abierta de hoy rebota 409 con el folio a continuar y no crea nada", async () => {
      abiertoHoy = { id: "r-9", folio: "HCL-000009" };
      await expect(service.create(USER, { customerId: "c-1" }, META)).rejects.toMatchObject({
        response: {
          message: "medical_clinic.record_open_today",
          recordId: "r-9",
          folio: "HCL-000009",
        },
      });
      expect(tx.medicalClinicRecord.create).not.toHaveBeenCalled();
    });

    it("busca el abierto del paciente SOLO del día del negocio", async () => {
      await service.create(USER, { customerId: "c-1" }, META);
      const consulta = tx.medicalClinicRecord.findFirst.mock.calls
        .map((c: [{ where: Record<string, unknown> }]) => c[0].where)
        .find((w: Record<string, unknown>) => w.consultationDate !== undefined);
      expect(consulta).toMatchObject({
        tenantId: TENANT,
        patientCustomerId: "c-1",
        status: "open",
      });
      const dia = consulta?.consultationDate as Date | undefined;
      expect(dia?.toISOString().slice(0, 10)).toBe("2026-09-03");
    });

    it("con una abierta de AYER sí abre folio nuevo y copia Datos Generales", async () => {
      anterior = expediente({
        id: "r-0",
        folio: "HCL-000000",
        consultationDate: new Date("2026-09-02"),
        sections: [{ sectionKey: "general_data", data: { sex: "M" } }],
      });
      await service.create(USER, { customerId: "c-1" }, META);
      expect(tx.medicalClinicRecord.create).toHaveBeenCalled();
      expect(tx.medicalClinicRecordSection.create).toHaveBeenCalledTimes(1);
    });
  });

  /** F9-CLINIC-26 — el candado viaja al cliente: `editable` y `lockReason`. */
  describe("el candado en el detalle", () => {
    it("abierta de hoy es editable, abierta de ayer está vencida y la cerrada dice cerrada", async () => {
      await expect(service.detail(USER, "r-1")).resolves.toMatchObject({
        editable: true,
        lockReason: null,
      });

      cargado = expediente({ consultationDate: new Date("2026-09-02") });
      await expect(service.detail(USER, "r-1")).resolves.toMatchObject({
        status: "open",
        editable: false,
        lockReason: "expired",
      });

      cargado = expediente({ status: "closed", closedAt: new Date() });
      await expect(service.detail(USER, "r-1")).resolves.toMatchObject({
        editable: false,
        lockReason: "closed",
      });
    });

    it("el buscador filtra por nombre del paciente y por rango de fechas de consulta", async () => {
      // F9-CLINIC-32: el nombre se busca sobre el SNAPSHOT del expediente
      // (así se llamaba cuando vino) sin distinguir mayúsculas, y las fechas
      // acotan la de consulta por los dos lados, en el calendario del negocio.
      await service.list(USER, {
        query: "luna",
        from: "2026-09-01",
        to: "2026-09-04",
        page: 1,
        pageSize: 20,
      });
      const { where } = tx.medicalClinicRecord.findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        tenantId: TENANT,
        patientName: { contains: "luna", mode: "insensitive" },
        consultationDate: { gte: new Date("2026-09-01"), lte: new Date("2026-09-04") },
      });
      expect(where.patientCustomerId).toBeUndefined();
      // El conteo usa el MISMO where: la paginación no puede contar otra cosa.
      expect(tx.medicalClinicRecord.count.mock.calls[0][0].where).toEqual(where);
    });

    it("sin filtros el listado no acota nada y va de la más reciente a la más antigua", async () => {
      await service.list(USER, { page: 1, pageSize: 20 });
      const args = tx.medicalClinicRecord.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ tenantId: TENANT });
      expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    });

    it("el listado no pide el contenido clínico: ni secciones ni órdenes", async () => {
      // F10-SEC2-30 (r1-4): con 100 expedientes por página, traer las secciones
      // eran cientos de MB para pintar un folio, un nombre y una fecha.
      await service.list(USER, { page: 1, pageSize: 100 });
      const args = tx.medicalClinicRecord.findMany.mock.calls[0][0];
      expect(args.include).toBeUndefined();
      expect(Object.keys(args.select).sort()).toEqual([
        "consultationDate",
        "createdAt",
        "doctor",
        "folio",
        "id",
        "patientName",
        "status",
      ]);
    });

    it("el listado también dice por qué no se puede capturar", async () => {
      tx.medicalClinicRecord.findMany.mockResolvedValue([
        expediente({ consultationDate: new Date("2026-09-02") }),
      ]);
      const res = await service.list(USER, { page: 1, pageSize: 20 });
      expect(res.rows[0]).toMatchObject({ editable: false, lockReason: "expired" });
    });

    it("cerrar una vencida se audita como cierre fuera del día de la consulta", async () => {
      cargado = expediente({ consultationDate: new Date("2026-09-02") });
      await service.close(USER, "r-1", META);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "medical_clinic.record.close",
          after: { consultationDate: "2026-09-02", closedOnConsultationDay: false },
        }),
      );
    });
  });

  /**
   * F9-CLINIC: iniciar la consulta ES atender el turno. Dejarlo «En espera»
   * mientras el paciente está adentro obliga a la recepcionista a marcarlo a
   * mano y la pantalla de turnos miente (Carlos, 2026-09-04).
   */
  describe("el turno del que salió la consulta", () => {
    it("queda atendido en la misma transacción", async () => {
      tx.receptionTurn.findFirst.mockResolvedValue({ id: "t-1", number: 5, status: "waiting" });
      await service.create(USER, { customerId: "c-1", turnId: "t-1" }, META);
      expect(tx.receptionTurn.updateMany).toHaveBeenCalledWith({
        where: { id: "t-1", tenantId: TENANT },
        data: expect.objectContaining({ status: "attended", attendedBy: "dr-1" }),
      });
    });

    it("un turno que se generó sin cliente queda ligado al paciente de la consulta", async () => {
      tx.receptionTurn.findFirst.mockResolvedValue({
        id: "t-9",
        number: 3,
        status: "waiting",
        customerId: null,
      });
      await service.create(USER, { customerId: "c-1", turnId: "t-9" }, META);
      expect(tx.receptionTurn.updateMany.mock.calls[0][0].data).toMatchObject({
        status: "attended",
        customerId: "c-1",
      });
    });

    it("un turno YA atendido desde Recepción igual queda ligado al paciente", async () => {
      // La recepcionista lo marcó al pasarlo al consultorio; el cliente se
      // liga igual, o la lista de turnos se queda diciendo «Sin cliente»
      // para alguien que ya está adentro (Carlos, 2026-09-04).
      tx.receptionTurn.findFirst.mockResolvedValue({
        id: "t-8",
        number: 5,
        status: "attended",
        customerId: null,
      });
      await service.create(USER, { customerId: "c-1", turnId: "t-8" }, META);
      const [{ where, data }] = tx.receptionTurn.updateMany.mock.calls[0];
      expect(where).not.toHaveProperty("status");
      expect(data).toMatchObject({ customerId: "c-1" });
    });

    it("ligar al paciente escribe también el nombre que la lista de turnos pinta", async () => {
      // La lista de Recepción NO lee el cliente vinculado: pinta la columna
      // snapshot `customerName`, que es la que sobrevive a un borrado. Ligar
      // solo el id deja el turno diciendo «Sin cliente» para siempre, con el
      // paciente ya adentro del consultorio (Carlos, 2026-09-04).
      tx.receptionTurn.findFirst.mockResolvedValue({
        id: "t-9",
        number: 3,
        status: "waiting",
        customerId: null,
      });
      await service.create(USER, { customerId: "c-1", turnId: "t-9" }, META);
      expect(tx.receptionTurn.updateMany.mock.calls[0][0].data).toMatchObject({
        customerId: "c-1",
        customerName: "Ana Pérez Luna",
      });
    });

    it("un turno que YA tenía cliente no se le cambia el nombre ni el id", async () => {
      tx.receptionTurn.findFirst.mockResolvedValue({
        id: "t-1",
        number: 5,
        status: "waiting",
        customerId: "otro",
      });
      await service.create(USER, { customerId: "c-1", turnId: "t-1" }, META);
      const { data } = tx.receptionTurn.updateMany.mock.calls[0][0];
      expect(data.customerId).toBeUndefined();
      expect(data.customerName).toBeUndefined();
    });

    it("sin turno no se toca ninguno", async () => {
      await service.create(USER, { customerId: "c-1" }, META);
      expect(tx.receptionTurn.updateMany).not.toHaveBeenCalled();
    });
  });
});
