import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigService } from "@nestjs/config";
import ExcelJS from "exceljs";
import { textoDelPdf } from "../../../test/e2e/support/pdf-text";
import type { Env } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { DashboardPaymentsService } from "./dashboard-payments.service";
import { salesExportQuerySchema, salesReportQuerySchema } from "./dto/sales-report.dto";
import { SalesExportService } from "./sales-export.service";
import { SalesReportService } from "./sales-report.service";
import { ShiftPdfService } from "./shift-pdf.service";
import { ShiftsReportService } from "./shifts-report.service";

/**
 * F10-SPLITPAY — los reportes leen los PAGOS de la venta (integration,
 * Postgres real + reloj falso: 15-mar-2026 12:00 CDMX).
 *
 * Una venta de $500 pagada con $300 en efectivo (entregó $500) y $200 con
 * tarjeta suma 300 al efectivo y 200 a la tarjeta en todos los lectores: el
 * pie del reporte de ventas, el Excel, la dona del panel y el turno. Donde se
 * rotula la venta, con más de un pago dice «Varios métodos».
 *
 * La columna vieja `sales.payment_method` de la venta mixta dice «transfer» A
 * PROPÓSITO: ningún pago fue por transferencia, así que si algún lector la
 * leyera en lugar de los pagos, la transferencia aparecería en sus totales.
 */
describe("los reportes leen los pagos de la venta (F10-SPLITPAY, integration)", () => {
  let prisma: PrismaService;
  let ventas: SalesReportService;
  let excel: SalesExportService;
  let dona: DashboardPaymentsService;
  let turnos: ShiftsReportService;
  let pdf: ShiftPdfService;

  const AHORA = new Date("2026-03-15T18:00:00.000Z");
  const VENDIDA_EN = new Date("2026-03-14T18:00:00.000Z");
  const relojFalso = { now: () => AHORA };

  let tenantId: string;
  let anaId: string;
  let turnoId: string;
  const SCOPE = { warehouseIds: "all" as const };
  const usuario = () => ({
    userId: anaId,
    tenantId,
    permissions: ["reports:read"],
    locale: "es" as const,
  });

  const stamp = randomUUID().slice(0, 6);
  const folios = {
    mixta: `SP-M-${stamp}`,
    efectivo: `SP-E-${stamp}`,
    anulada: `SP-A-${stamp}`,
  };

  /** Las llaves de verdad, del `pdf.json` en español, como en la prueba del renderer. */
  const t = (key: string): string => {
    const [archivo, ...ruta] = key.split(".");
    const raiz = JSON.parse(
      readFileSync(join(__dirname, `../../i18n/es/${archivo}.json`), "utf8"),
    ) as Record<string, unknown>;
    const valor = ruta.reduce<unknown>(
      (nodo, parte) => (nodo as Record<string, unknown> | undefined)?.[parte],
      raiz,
    );
    return typeof valor === "string" ? valor : key;
  };

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService<Env, true>({ DATABASE_URL: process.env.DATABASE_URL }),
    );
    await prisma.onModuleInit();
    ventas = new SalesReportService(prisma);
    excel = new SalesExportService(ventas);
    dona = new DashboardPaymentsService(prisma, relojFalso);
    turnos = new ShiftsReportService(prisma);
    pdf = new ShiftPdfService(prisma, turnos);

    const tenant = await prisma.tenant.create({
      data: { name: `Pagos ${stamp}`, timezone: "America/Mexico_City" },
    });
    tenantId = tenant.id;
    await prisma.withTenantContext(tenantId, async (tx) => {
      const ana = await tx.user.create({
        data: {
          tenantId,
          email: `ana-${randomUUID()}@example.com`,
          firstName: "Ana",
          lastName: "Pérez",
        },
      });
      anaId = ana.id;
      const almacen = await tx.warehouse.create({
        data: { tenantId, code: `WH-${Math.random().toString(36).slice(2, 10)}`, name: "Central" },
      });
      const turno = await tx.cashboxSession.create({
        data: {
          folio: `TUR-${randomUUID().slice(0, 8)}`,
          tenantId,
          warehouseId: almacen.id,
          openedBy: ana.id,
          openedAt: new Date("2026-03-14T15:00:00.000Z"),
          status: "closed",
          closedBy: ana.id,
          closedAt: new Date("2026-03-14T23:00:00.000Z"),
        },
      });
      turnoId = turno.id;

      type Pago = { method: "cash" | "card" | "transfer"; amount: string; received?: string };
      const vender = (
        folio: string,
        total: string,
        paymentMethod: "cash" | "card" | "transfer",
        pagos: Pago[],
        anulada = false,
      ) =>
        tx.sale.create({
          data: {
            tenantId,
            folio,
            warehouseId: almacen.id,
            cashboxSessionId: turno.id,
            createdBy: ana.id,
            createdAt: VENDIDA_EN,
            paymentMethod,
            subtotal: total,
            total,
            ...(anulada
              ? {
                  status: "canceled" as const,
                  canceledBy: ana.id,
                  canceledAt: new Date("2026-03-14T20:00:00.000Z"),
                  cancelReason: "Prueba",
                }
              : { status: "completed" as const }),
            payments: {
              create: pagos.map((p) => ({ tenantId, cashboxSessionId: turno.id, ...p })),
            },
          },
        });

      await vender(folios.mixta, "500.00", "transfer", [
        { method: "cash", amount: "300.00", received: "500.00" },
        { method: "card", amount: "200.00" },
      ]);
      await vender(folios.efectivo, "100.00", "cash", [
        { method: "cash", amount: "100.00", received: "100.00" },
      ]);
      await vender(folios.anulada, "70.00", "card", [{ method: "card", amount: "70.00" }], true);
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe("el reporte de ventas", () => {
    it("el pie suma los importes de los pagos por método, sin las anuladas", async () => {
      const pagina = await ventas.list(usuario(), SCOPE, salesReportQuerySchema.parse({}));

      // 300 de la mixta + 100 de la de efectivo; la tarjeta, solo los 200 de
      // la mixta (los 70 de la anulada no entraron). Ninguna transferencia.
      expect(pagina.totals).toEqual([
        { paymentMethod: "cash", total: "400.00" },
        { paymentMethod: "card", total: "200.00" },
      ]);
      // El pie por canal sigue sumando el total de las ventas: el mismo 600.
      expect(pagina.channelTotals).toEqual([{ channel: null, total: "600.00" }]);
    });

    it("cada fila trae sus pagos en el orden del catálogo, con el importe como texto", async () => {
      const { rows } = await ventas.list(usuario(), SCOPE, salesReportQuerySchema.parse({}));
      const porFolio = new Map(rows.map((r) => [r.folio, r]));

      expect(porFolio.get(folios.mixta)?.payments).toEqual([
        { method: "cash", amount: "300" },
        { method: "card", amount: "200" },
      ]);
      expect(porFolio.get(folios.efectivo)?.payments).toEqual([{ method: "cash", amount: "100" }]);
      expect(porFolio.get(folios.anulada)?.payments).toEqual([{ method: "card", amount: "70" }]);
    });

    it("las filas del Excel (`exportRows`) traen los mismos pagos que la pantalla", async () => {
      const filas = await ventas.exportRows(usuario(), SCOPE, salesReportQuerySchema.parse({}));
      const mixta = filas.find((r) => r.folio === folios.mixta);

      expect(mixta?.payments).toEqual([
        { method: "cash", amount: "300" },
        { method: "card", amount: "200" },
      ]);
    });
  });

  describe("el Excel de ventas", () => {
    const hoja = async () => {
      const { body } = await excel.build(
        usuario(),
        SCOPE,
        salesExportQuerySchema.parse({ format: "xlsx" }),
      );
      const libro = new ExcelJS.Workbook();
      type XlsxInput = Parameters<typeof libro.xlsx.load>[0];
      await libro.xlsx.load(body as unknown as XlsxInput);
      const sheet = libro.worksheets[0];
      if (sheet === undefined) {
        throw new Error("sin hoja");
      }
      const filas: unknown[][] = [];
      sheet.eachRow((fila) => {
        filas.push((fila.values as unknown[]).slice(1));
      });
      return filas;
    };

    it("la venta mixta dice «Varios métodos» y reparte su importe en las columnas por método", async () => {
      const [encabezado = [], ...filas] = await hoja();
      const pago = encabezado.indexOf("Pago");
      const mixta = filas.find((f) => f[0] === folios.mixta) ?? [];
      const efectivo = filas.find((f) => f[0] === folios.efectivo) ?? [];

      expect(encabezado.slice(-3)).toEqual(["Efectivo", "Tarjeta", "Transferencia"]);
      expect(mixta[pago]).toBe("Varios métodos");
      expect(mixta.slice(-3)).toEqual([300, 200, 0]);
      // Con un solo pago, el método de siempre y todo su importe en su columna.
      expect(efectivo[pago]).toBe("Efectivo");
      expect(efectivo.slice(-3)).toEqual([100, 0, 0]);
    });
  });

  describe("la dona del panel", () => {
    it("reparte por el importe de cada pago", async () => {
      const r = await dona.paymentMethods(usuario(), SCOPE, "month");

      // 400 de 600 en efectivo y 200 de 600 con tarjeta.
      expect(r.methods).toEqual([
        { method: "cash", total: "400", pct: 66.7 },
        { method: "card", total: "200", pct: 33.3 },
      ]);
    });
  });

  describe("el turno", () => {
    it("el detalle suma los pagos por método y cada venta trae sus pagos", async () => {
      const detalle = await turnos.detail(usuario(), SCOPE, turnoId);

      // Al cajón entró solo la parte en efectivo de la mixta: 300 + 100.
      expect(detalle.totals).toEqual([
        { method: "cash", total: "400", count: 2 },
        { method: "card", total: "200", count: 1 },
        { method: "transfer", total: "0", count: 0 },
      ]);
      const mixta = detalle.sales.find((v) => v.folio === folios.mixta);
      expect(mixta?.payments).toEqual([
        { method: "cash", amount: "300" },
        { method: "card", amount: "200" },
      ]);
      expect(detalle.sales.find((v) => v.folio === folios.efectivo)?.payments).toEqual([
        { method: "cash", amount: "100" },
      ]);
    });

    it("el PDF del turno rotula la venta mixta como «Varios métodos»", async () => {
      const { body } = await pdf.build(usuario(), SCOPE, turnoId, "es", t);
      const texto = textoDelPdf(body);

      expect(texto).toContain("Varios métodos");
      expect(texto).not.toContain("pdf.shiftClose");
      // La de un solo pago y el arqueo, como siempre.
      expect(texto).toContain("Efectivo (2)");
      expect(texto).toContain("400.00");
      expect(texto).toContain("Tarjeta (1)");
    });
  });
});
