import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Env } from "../../config/env.schema";
import { type Prisma, PrismaClient } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";

/**
 * Integration (Postgres real) — F9-CLINIC-02/03/04/21: el modelo de datos
 * del Consultorio Médico.
 *
 * Lo que fija:
 *  - las siete tablas `medical_clinic_*` llevan la RLS canónica desde el
 *    minuto cero (con el rol REAL de la app, sin bypass);
 *  - los CHECKs de coherencia (un expediente cerrado sin hora, un sexo fuera
 *    del catálogo, una línea de gabinete en una receta, un folio `COT-` sin
 *    cotización) no pueden existir ni por bug;
 *  - borrar al cliente deja el expediente vivo con el snapshot; borrar el
 *    expediente arrastra sus secciones; un estudio en una orden no se borra.
 */
describe("modelo de datos del Consultorio Médico (F9-CLINIC-02/03/04/21)", () => {
  let prisma: PrismaService;
  /** El dueño de la base: desde F10-SEC2-30 la aplicación no puede borrar un expediente. */
  let admin: PrismaClient;
  let tenantA: string;
  let tenantB: string;
  let doctorA: string;
  const stamp = Date.now();
  const hoy = new Date("2026-09-03");

  /** Transacción con el rol REAL de la app (sin bypass de RLS). */
  const asAppRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE sellpoint_app`;
      return fn(tx);
    });

  const expediente = (tenantId: string, doctor: string, folio: string, extra = {}) => ({
    tenantId,
    folio,
    patientName: "Ana Pérez",
    doctorUserId: doctor,
    consultationDate: hoy,
    ...extra,
  });

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    admin = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL,
      }),
    });
    tenantA = (await prisma.tenant.create({ data: { name: `Clinic A ${stamp}` } })).id;
    tenantB = (await prisma.tenant.create({ data: { name: `Clinic B ${stamp}` } })).id;
    const medico = async (tenantId: string) =>
      (
        await prisma.withTenantContext(tenantId, (tx) =>
          tx.user.create({
            data: {
              tenantId,
              email: `dr-${stamp}-${tenantId.slice(0, 6)}@example.com`,
              firstName: "Gregorio",
              lastName: "House",
            },
          }),
        )
      ).id;
    doctorA = await medico(tenantA);
    await medico(tenantB);
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.withTenantContext(tenantId, async (tx) => {
        await tx.medicalClinicLabStudy.create({
          data: { tenantId, code: "BH", name: "Biometría hemática", price: "180" },
        });
        await tx.medicalClinicSettings.create({ data: { tenantId } });
      });
    }
  });

  afterAll(async () => {
    await admin.$disconnect();
    await prisma.onModuleDestroy();
  });

  describe("RLS en las siete tablas", () => {
    it.each([
      "medicalClinicLabStudy",
      "medicalClinicDiagnosticStudy",
      "medicalClinicRecord",
      "medicalClinicRecordSection",
      "medicalClinicOrder",
      "medicalClinicOrderLine",
      "medicalClinicSettings",
    ] as const)(
      "%s: sin contexto de tenant, cero filas con el rol real de la app",
      async (modelo) => {
        const filas = await asAppRole((tx) =>
          (tx[modelo] as unknown as { findMany: () => Promise<unknown[]> }).findMany(),
        );
        expect(filas).toHaveLength(0);
      },
    );

    it("el contexto del tenant A no ve el catálogo ni la configuración del tenant B", async () => {
      const [estudios, ajustes] = await asAppRole(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
        return Promise.all([
          tx.medicalClinicLabStudy.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
          tx.medicalClinicSettings.findMany({ where: { tenantId: { in: [tenantA, tenantB] } } }),
        ]);
      });
      expect(estudios.map((f) => f.tenantId)).toEqual([tenantA]);
      expect(ajustes.map((f) => f.tenantId)).toEqual([tenantA]);
    });

    it("WITH CHECK: desde el contexto de A no se inserta un estudio de B", async () => {
      await expect(
        asAppRole(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}::text, true)`;
          return tx.medicalClinicLabStudy.create({
            data: { tenantId: tenantB, code: "CRUZADO", name: "Cruzado" },
          });
        }),
      ).rejects.toThrow();
    });
  });

  describe("catálogos (F9-CLINIC-02)", () => {
    it("el mismo código cabe en dos negocios, no dos veces en el mismo", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicLabStudy.create({
            data: { tenantId: tenantA, code: "BH", name: "Otra" },
          }),
        ),
      ).rejects.toMatchObject({ code: "P2002" });
    });

    it("un precio negativo o un código vacío rebotan en el CHECK", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicDiagnosticStudy.create({
            data: { tenantId: tenantA, code: "RX", name: "Rayos X", price: "-1" },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicDiagnosticStudy.create({
            data: { tenantId: tenantA, code: "  ", name: "X" },
          }),
        ),
      ).rejects.toThrow();
    });
  });

  describe("expediente y secciones (F9-CLINIC-03)", () => {
    it("un expediente cerrado sin hora, o con sexo fuera del catálogo, rebota", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicRecord.create({
            data: expediente(tenantA, doctorA, "HCL-000901", { status: "closed" }),
          }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicRecord.create({
            data: expediente(tenantA, doctorA, "HCL-000902", { patientSex: "Q" }),
          }),
        ),
      ).rejects.toThrow();
    });

    /** F9-CLINIC-27 — la regla «una consulta abierta por paciente y día» en la base. */
    it("dos consultas ABIERTAS del mismo paciente y día rebotan; cerradas o de otro día caben", async () => {
      const paciente = await prisma.withTenantContext(tenantA, (tx) =>
        tx.customer.create({
          data: { tenantId: tenantA, firstName: "Rosa", lastName: "Luna" },
        }),
      );
      const abrir = (folio: string, extra = {}) =>
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicRecord.create({
            data: expediente(tenantA, doctorA, folio, {
              patientCustomerId: paciente.id,
              ...extra,
            }),
          }),
        );

      await abrir("HCL-000910");
      await expect(abrir("HCL-000911")).rejects.toThrow();

      // Otro día: es otra consulta, cabe.
      const ayer = new Date(hoy);
      ayer.setUTCDate(ayer.getUTCDate() - 1);
      await expect(abrir("HCL-000912", { consultationDate: ayer })).resolves.toBeTruthy();

      // Cerrada: ya no estorba, el paciente puede volver por la tarde.
      await expect(
        abrir("HCL-000913", { status: "closed", closedAt: new Date(), closedBy: doctorA }),
      ).resolves.toBeTruthy();
    });

    it("dos filas de la misma sección rebotan; borrar el expediente arrastra las suyas", async () => {
      const id = await prisma.withTenantContext(tenantA, async (tx) => {
        const rec = await tx.medicalClinicRecord.create({
          data: expediente(tenantA, doctorA, "HCL-000903"),
        });
        await tx.medicalClinicRecordSection.create({
          data: {
            tenantId: tenantA,
            recordId: rec.id,
            sectionKey: "general_data",
            data: { sex: "F" },
          },
        });
        return rec.id;
      });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicRecordSection.create({
            data: { tenantId: tenantA, recordId: id, sectionKey: "general_data", data: {} },
          }),
        ),
      ).rejects.toMatchObject({ code: "P2002" });

      await admin.medicalClinicRecord.delete({ where: { id } });
      expect(await admin.medicalClinicRecordSection.count({ where: { recordId: id } })).toBe(0);
    });

    /**
     * F9-CLINIC-HC-22 — el catálogo CIE-10 es GLOBAL: sin tenant, sin RLS, y
     * viene lleno desde la migración (14 485 códigos de la DGIS 2024-04-16).
     */
    it("el catálogo CIE-10 viene lleno desde la migración y no tiene RLS", async () => {
      const [conteo] = await prisma.$queryRaw<{ total: bigint; vigentes: bigint }[]>`
        SELECT count(*) AS total, count(*) FILTER (WHERE is_valid) AS vigentes
        FROM medical_clinic_icd10_codes`;
      expect(Number(conteo?.total)).toBe(14485);
      expect(Number(conteo?.vigentes)).toBe(12551);
      const [rls] = await prisma.$queryRaw<{ relrowsecurity: boolean; policies: bigint }[]>`
        SELECT c.relrowsecurity,
               (SELECT count(*) FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname = 'medical_clinic_icd10_codes'`;
      expect(rls).toMatchObject({ relrowsecurity: false });
      expect(Number(rls?.policies)).toBe(0);
      // Con punto, clave DGIS y título con acento, tal cual la fuente.
      const j069 = await prisma.medicalClinicIcd10Code.findUnique({ where: { code: "J06.9" } });
      expect(j069).toMatchObject({
        dgisKey: "J069",
        title: "INFECCIÓN AGUDA DE LAS VÍAS RESPIRATORIAS SUPERIORES, NO ESPECIFICADA",
        search: "infeccion aguda de las vias respiratorias superiores, no especificada",
        chapter: "X",
        sex: null,
        isValid: true,
      });
    });

    /** F9-CLINIC-HC-05 — la seña de la heredada sobrevive en NULL si el origen se borra. */
    it("source_record_id: nullable, FK a expedientes con SET NULL; borrar el origen no borra la heredada", async () => {
      const columna = await prisma.$queryRaw<{ is_nullable: string; data_type: string }[]>`
        SELECT is_nullable, data_type FROM information_schema.columns
        WHERE table_name = 'medical_clinic_record_sections' AND column_name = 'source_record_id'`;
      expect(columna).toEqual([{ is_nullable: "YES", data_type: "uuid" }]);

      const { origenId, heredadaId } = await prisma.withTenantContext(tenantA, async (tx) => {
        const origen = await tx.medicalClinicRecord.create({
          data: expediente(tenantA, doctorA, "HCL-000920"),
        });
        const nuevo = await tx.medicalClinicRecord.create({
          data: expediente(tenantA, doctorA, "HCL-000921"),
        });
        const heredada = await tx.medicalClinicRecordSection.create({
          data: {
            tenantId: tenantA,
            recordId: nuevo.id,
            sectionKey: "allergies",
            data: { negated: true },
            sourceRecordId: origen.id,
          },
        });
        return { origenId: origen.id, heredadaId: heredada.id };
      });
      await admin.medicalClinicRecord.delete({ where: { id: origenId } });
      const despues = await admin.medicalClinicRecordSection.findUnique({
        where: { id: heredadaId },
      });
      expect(despues).toMatchObject({ sourceRecordId: null, data: { negated: true } });
    });

    it("borrar al cliente deja el expediente vivo: patient_customer_id NULL y el nombre en el snapshot", async () => {
      const rec = await prisma.withTenantContext(tenantA, async (tx) => {
        const cliente = await tx.customer.create({
          data: { tenantId: tenantA, firstName: "Rosa", lastName: "Luna" },
        });
        const creado = await tx.medicalClinicRecord.create({
          data: expediente(tenantA, doctorA, "HCL-000904", {
            patientCustomerId: cliente.id,
            patientName: "Rosa Luna",
          }),
        });
        await tx.customer.delete({ where: { id: cliente.id } });
        return tx.medicalClinicRecord.findUniqueOrThrow({ where: { id: creado.id } });
      });
      expect(rec.patientCustomerId).toBeNull();
      expect(rec.patientName).toBe("Rosa Luna");
    });
  });

  describe("órdenes y líneas (F9-CLINIC-04)", () => {
    let recordId: string;
    let labStudyId: string;

    beforeAll(async () => {
      await prisma.withTenantContext(tenantA, async (tx) => {
        recordId = (
          await tx.medicalClinicRecord.create({
            data: expediente(tenantA, doctorA, "HCL-000905"),
          })
        ).id;
        labStudyId = (
          await tx.medicalClinicLabStudy.findFirstOrThrow({ where: { tenantId: tenantA } })
        ).id;
      });
    });

    const orden = (folio: string, kind: string, extra = {}) => ({
      tenantId: tenantA,
      recordId,
      kind,
      folio,
      createdBy: doctorA,
      ...extra,
    });

    it("una línea de laboratorio en una RECETA rebota; dos referencias rebotan; cantidad 0 rebota", async () => {
      const recetaId = (
        await prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({ data: orden("ORM-000901", "prescription") }),
        )
      ).id;
      const linea = (extra: Record<string, unknown>) =>
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrderLine.create({
            data: {
              tenantId: tenantA,
              orderId: recetaId,
              orderKind: "prescription",
              lineNo: 1,
              description: "x",
              quantity: 1,
              unitPrice: 0,
              ...extra,
            },
          }),
        );
      await expect(linea({ labStudyId })).rejects.toThrow();
      const producto = await prisma.withTenantContext(tenantA, (tx) =>
        tx.product.create({ data: { tenantId: tenantA, sku: `P-${stamp}`, name: "Paracetamol" } }),
      );
      await expect(linea({ productId: producto.id, labStudyId })).rejects.toThrow();
      await expect(linea({ productId: producto.id, quantity: 0 })).rejects.toThrow();
      await expect(linea({ productId: producto.id })).resolves.toMatchObject({ lineNo: 1 });
    });

    it("un estudio que ya está en una orden no se borra (RESTRICT)", async () => {
      await prisma.withTenantContext(tenantA, async (tx) => {
        const lab = await tx.medicalClinicOrder.create({ data: orden("ORM-000902", "lab_order") });
        await tx.medicalClinicOrderLine.create({
          data: {
            tenantId: tenantA,
            orderId: lab.id,
            orderKind: "lab_order",
            lineNo: 1,
            labStudyId,
            description: "Biometría hemática",
            quantity: 1,
            unitPrice: 180,
          },
        });
      });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicLabStudy.delete({ where: { id: labStudyId } }),
        ),
      ).rejects.toMatchObject({ code: "P2003" });
    });

    it("el prefijo no miente: COT- sin cotización rebota; varias ORM- sin cotización caben", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({ data: orden("COT-000909", "lab_order") }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({ data: orden("ORM-000903", "diagnostic_order") }),
        ),
      ).resolves.toMatchObject({ quoteId: null });
    });

    // Carlos (2026-11-16): un negocio en Estados Unidos o Canadá cotiza con
    // `QTE` y su orden no cobrada es `ORD`. La regla es la misma.
    it("el prefijo no miente en inglés: QTE- sin cotización rebota; con ella cabe, y ORD- sin ella cabe", async () => {
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({ data: orden("QTE-000909", "lab_order") }),
        ),
      ).rejects.toThrow();
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({ data: orden("ORD-000903", "diagnostic_order") }),
        ),
      ).resolves.toMatchObject({ quoteId: null });
      await expect(
        prisma.withTenantContext(tenantA, async (tx) => {
          const almacen = await tx.warehouse.create({
            data: { tenantId: tenantA, code: `WQ-${stamp}`, name: "Main" },
          });
          const q = await tx.quote.create({
            data: {
              tenantId: tenantA,
              folio: "QTE-000911",
              warehouseId: almacen.id,
              total: 0,
              createdBy: doctorA,
            },
          });
          return tx.medicalClinicOrder.create({
            data: orden("QTE-000911", "lab_order", { quoteId: q.id }),
          });
        }),
      ).resolves.toMatchObject({ folio: "QTE-000911" });
    });

    it("una cotización solo sostiene UNA orden (UNIQUE quote_id)", async () => {
      const quoteId = await prisma.withTenantContext(tenantA, async (tx) => {
        const almacen = await tx.warehouse.create({
          data: { tenantId: tenantA, code: `W-${stamp}`, name: "Central" },
        });
        const q = await tx.quote.create({
          data: {
            tenantId: tenantA,
            folio: "COT-000901",
            warehouseId: almacen.id,
            total: 0,
            createdBy: doctorA,
          },
        });
        await tx.medicalClinicOrder.create({
          data: orden("COT-000901", "lab_order", { quoteId: q.id }),
        });
        return q.id;
      });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicOrder.create({
            data: orden("COT-000902", "lab_order", { quoteId }),
          }),
        ),
      ).rejects.toMatchObject({ code: "P2002" });
    });
  });

  describe("configuración (F9-CLINIC-21)", () => {
    it("nace vendiendo solo medicamentos, y hay una fila por negocio", async () => {
      const fila = await prisma.withTenantContext(tenantA, (tx) =>
        tx.medicalClinicSettings.findUniqueOrThrow({ where: { tenantId: tenantA } }),
      );
      expect(fila).toMatchObject({
        sellsMedications: true,
        sellsLabStudies: false,
        sellsDiagnosticStudies: false,
      });
      await expect(
        prisma.withTenantContext(tenantA, (tx) =>
          tx.medicalClinicSettings.create({ data: { tenantId: tenantA } }),
        ),
      ).rejects.toMatchObject({ code: "P2002" });
    });
  });

  /**
   * F9-CLINIC-29 — lo vendido por ítem desde el consultorio, como VISTA sobre
   * la venta real: sin segunda copia que sincronizar. Anular una venta la saca
   * sola, y renombrar un estudio no parte su historial porque se une por id.
   */
  describe("la vista medical_clinic_sold_items (F9-CLINIC-29)", () => {
    let ventaId: string;
    let estudioId: string;
    let productoId: string;

    beforeAll(async () => {
      await prisma.withTenantContext(tenantA, async (tx) => {
        const almacen = await tx.warehouse.create({
          data: { tenantId: tenantA, code: `WV-${stamp}`, name: "Central vista" },
        });
        const expedienteId = (
          await tx.medicalClinicRecord.create({
            data: expediente(tenantA, doctorA, `HCL-00095${stamp % 10}`),
          })
        ).id;
        const estudio = await tx.medicalClinicLabStudy.create({
          data: { tenantId: tenantA, code: `BHV-${stamp}`, name: "Biometría", price: 350 },
        });
        estudioId = estudio.id;
        const producto = await tx.product.create({
          data: { tenantId: tenantA, sku: `MED-${stamp}`, name: "Paracetamol" },
        });
        productoId = producto.id;

        // Una orden con las DOS formas: el estudio del catálogo propio y un
        // medicamento del almacén.
        const cotLab = await tx.quote.create({
          data: {
            tenantId: tenantA,
            folio: "COT-000950",
            warehouseId: almacen.id,
            total: 350,
            createdBy: doctorA,
          },
        });
        const orden = await tx.medicalClinicOrder.create({
          data: {
            tenantId: tenantA,
            recordId: expedienteId,
            kind: "lab_order",
            folio: "COT-000950",
            quoteId: cotLab.id,
            createdBy: doctorA,
          },
        });
        const lineaEstudio = await tx.medicalClinicOrderLine.create({
          data: {
            tenantId: tenantA,
            orderId: orden.id,
            orderKind: "lab_order",
            lineNo: 1,
            labStudyId: estudio.id,
            description: "Biometría",
            quantity: 1,
            unitPrice: 350,
          },
        });
        const cotReceta = await tx.quote.create({
          data: {
            tenantId: tenantA,
            folio: "COT-000951",
            warehouseId: almacen.id,
            total: 90,
            createdBy: doctorA,
          },
        });
        const receta = await tx.medicalClinicOrder.create({
          data: {
            tenantId: tenantA,
            recordId: expedienteId,
            kind: "prescription",
            folio: "COT-000951",
            quoteId: cotReceta.id,
            createdBy: doctorA,
          },
        });
        const lineaMedicamento = await tx.medicalClinicOrderLine.create({
          data: {
            tenantId: tenantA,
            orderId: receta.id,
            orderKind: "prescription",
            lineNo: 1,
            productId: producto.id,
            description: "Paracetamol",
            quantity: 2,
            unitPrice: 45,
          },
        });

        const sesion = await tx.cashboxSession.create({
          data: {
            folio: `TUR-${randomUUID().slice(0, 8)}`,
            tenantId: tenantA,
            warehouseId: almacen.id,
            openedBy: doctorA,
          },
        });
        const venta = await tx.sale.create({
          data: {
            tenantId: tenantA,
            cashboxSessionId: sesion.id,
            folio: "VTA-000950",
            warehouseId: almacen.id,
            subtotal: 440,
            discount: 0,
            total: 440,
            paymentMethod: "cash",
            createdBy: doctorA,
            items: {
              create: [
                {
                  tenantId: tenantA,
                  lineNo: 1,
                  kind: "concept",
                  conceptDescription: "Biometría",
                  sourceModule: "medical_clinic",
                  sourceRef: lineaEstudio.id,
                  quantity: 1,
                  unitPrice: 350,
                  discount: 0,
                  lineTotal: 350,
                },
                {
                  tenantId: tenantA,
                  lineNo: 2,
                  kind: "product",
                  productId: producto.id,
                  sourceModule: "medical_clinic",
                  sourceRef: lineaMedicamento.id,
                  quantity: 2,
                  unitPrice: 45,
                  discount: 0,
                  lineTotal: 90,
                },
                // Una venta de mostrador en la MISMA venta: sin origen.
                {
                  tenantId: tenantA,
                  lineNo: 3,
                  kind: "product",
                  productId: producto.id,
                  quantity: 1,
                  unitPrice: 45,
                  discount: 0,
                  lineTotal: 45,
                },
              ],
            },
          },
        });
        ventaId = venta.id;
      });
    });

    const filas = (tenantId: string) =>
      prisma.withTenantContext(
        tenantId,
        (tx) =>
          tx.$queryRaw<
            {
              item_kind: string;
              lab_study_id: string | null;
              product_id: string | null;
              sale_status: string;
              quantity: string;
              line_total: string;
            }[]
          >`SELECT item_kind, lab_study_id, product_id, sale_status,
                  quantity::text, line_total::text
             FROM medical_clinic_sold_items
            WHERE sale_id = ${ventaId}::uuid
            ORDER BY item_kind`,
      );

    it("F4-TAX-20: la vista expone el impuesto de cada línea, para que el top reste lo que no es ingreso", async () => {
      const filasConImpuesto = await prisma.withTenantContext(
        tenantA,
        (tx) =>
          tx.$queryRaw<{ tax_amount: string }[]>`SELECT tax_amount::text
             FROM medical_clinic_sold_items
            WHERE sale_id = ${ventaId}::uuid`,
      );
      expect(filasConImpuesto.map((f) => f.tax_amount)).toEqual(["0.00", "0.00"]);
    });

    it("lista lo vendido desde el consultorio y deja fuera lo de mostrador", async () => {
      const vendido = await filas(tenantA);
      expect(vendido).toHaveLength(2);
      expect(vendido.find((f) => f.item_kind === "lab_study")).toMatchObject({
        lab_study_id: estudioId,
        sale_status: "completed",
        line_total: "350.00",
      });
      expect(vendido.find((f) => f.item_kind === "medication")).toMatchObject({
        product_id: productoId,
        quantity: "2.0000",
        line_total: "90.00",
      });
    });

    it("una venta anulada sigue en la vista, marcada: el top la filtra por status", async () => {
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.sale.update({
          where: { id: ventaId },
          data: { status: "canceled", canceledAt: new Date(), canceledBy: doctorA },
        }),
      );
      const vendido = await filas(tenantA);
      expect(vendido.every((f) => f.sale_status === "canceled")).toBe(true);
      await prisma.withTenantContext(tenantA, (tx) =>
        tx.sale.update({
          where: { id: ventaId },
          data: { status: "completed", canceledAt: null, canceledBy: null },
        }),
      );
    });

    it("la vista respeta la RLS: el negocio B no ve nada del A", async () => {
      const desdeB = await filas(tenantB);
      expect(desdeB).toHaveLength(0);
      // Y con el rol REAL de la app, sin bypass.
      const conRolApp = await asAppRole(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB}::text, true)`;
        return tx.$queryRaw<
          { n: bigint }[]
        >`SELECT count(*)::bigint AS n FROM medical_clinic_sold_items`;
      });
      expect(Number(conRolApp[0]?.n ?? 0)).toBe(0);
    });
  });
});
