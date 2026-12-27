import { Injectable } from "@nestjs/common";
import type { Locale } from "@sellpoint/shared";
import {
  hasValidMoneyScale,
  MONEY_MAX,
  normalizeCode,
  STUDY_CODE_MAX,
  STUDY_DESCRIPTION_MAX,
  STUDY_NAME_MAX,
} from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { spreadsheetFilenameBase, spreadsheetSheetName } from "../../common/spreadsheet/filenames";
import { localizeHeaders } from "../../common/spreadsheet/import-headers";
import { columnIndexes, serializeSpreadsheet } from "../../common/spreadsheet/spreadsheet";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import {
  type ImportRowError,
  loadTaxGroupIndex,
  readImportWorkbook,
  resolveTaxGroupCode,
  translateImportErrors,
} from "../catalogs/import-engine";

/**
 * Las columnas, en el orden en que el dueño las lee. Sin campos
 * personalizados: el catálogo de estudios no pasa por el motor de catálogos
 * —es del módulo, no del negocio genérico—, así que la plantilla es fija.
 */
// F4-TAX-11: `impuesto` lleva el CÓDIGO del grupo; vacío = el default del negocio.
const COLUMNAS = ["codigo", "nombre", "descripcion", "costo", "precio", "impuesto"] as const;

/** Las que en el xlsx van como NÚMERO; el código y el impuesto son texto. */
const NUMERICAS = columnIndexes(COLUMNAS, ["costo", "precio"]);
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/**
 * F10-SEC2-30 — los mismos largos que el formulario. Sin ellos, un código de 65
 * caracteres pasaba la revisión y fallaba al guardar, y un nombre de 30,000 se
 * guardaba y salía en cada ticket.
 */
const LARGOS = [
  { column: "codigo", max: STUDY_CODE_MAX, message: "medical_clinic.import_code_too_long" },
  { column: "nombre", max: STUDY_NAME_MAX, message: "medical_clinic.import_name_too_long" },
  {
    column: "descripcion",
    max: STUDY_DESCRIPTION_MAX,
    message: "medical_clinic.import_description_too_long",
  },
] as const;

export interface StudyImportReport {
  valid: number;
  failed: number;
  created: number;
  updated: number;
  errors: ImportRowError[];
  applied: boolean;
}

interface FilaLeida {
  row: number;
  code: string;
  name: string;
  description: string | null;
  cost: number | null;
  price: number | null;
  /** F4-TAX-11: null = hereda el default (la celda vino vacía). */
  taxGroupId: string | null;
  existing: Existente | null;
}

/** Lo que ya estaba dado de alta con ese código: su id y lo que costaba. */
interface Existente {
  id: string;
  cost: Prisma.Decimal | null;
  price: Prisma.Decimal | null;
}

/** El costo o el precio de un estudio, en un lado de la bitácora. */
type MontosDeEstudio = { code: string; cost?: string | null; price?: string | null };

/**
 * F10-SEC2-30 — a qué estudios les cambia el costo o el precio, de cuánto a
 * cuánto. Una celda vacía conserva lo que había, así que no es un cambio.
 */
function cambiosDeMonto(filas: readonly FilaLeida[]): {
  antes: MontosDeEstudio[];
  despues: MontosDeEstudio[];
} {
  const antes: MontosDeEstudio[] = [];
  const despues: MontosDeEstudio[] = [];
  for (const { code, existing, cost, price } of filas) {
    if (existing === null) continue;
    const de: MontosDeEstudio = { code };
    const a: MontosDeEstudio = { code };
    for (const [campo, nuevo] of [
      ["cost", cost],
      ["price", price],
    ] as const) {
      const actual = existing[campo];
      if (nuevo === null || actual?.equals(nuevo)) continue;
      de[campo] = actual?.toString() ?? null;
      a[campo] = new Prisma.Decimal(nuevo).toString();
    }
    if (Object.keys(a).length > 1) {
      antes.push(de);
      despues.push(a);
    }
  }
  return { antes, despues };
}

/** Lo mínimo que el importador necesita de los dos delegates. */
interface ImportDelegate {
  findMany(args: {
    where?: Record<string, unknown>;
    orderBy?: { code: "asc" };
    select?: Record<string, boolean>;
  }): Promise<
    {
      id: string;
      code: string;
      name?: string;
      description?: string | null;
      cost?: { toString(): string } | null;
      price?: { toString(): string } | null;
      taxGroupId?: string | null;
    }[]
  >;
  createMany(args: { data: Record<string, unknown>[] }): Promise<{ count: number }>;
  update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<{ id: string }>;
}

export interface StudyImportConfig {
  /** `lab_study` | `diagnostic_study`: acción de auditoría y nombre del archivo. */
  resource: string;
  sheetName: string;
  filenameBase: string;
  /** La fila de ejemplo cuando el catálogo está vacío. */
  ejemplo: string[];
  delegate(tx: Prisma.TransactionClient): ImportDelegate;
}

/**
 * F9-CLINIC — importar estudios desde Excel.
 *
 * Mismo molde que `services-import.service.ts` (Carlos, 2026-09-04: «que uses
 * la misma forma y estilos»): la plantilla trae lo ya dado de alta para
 * editarlo y resubirlo, el match es por CÓDIGO —la llave que el dueño ve—, y
 * una corrida en seco reporta sin escribir.
 *
 * Parametrizado por delegate como `StudyCatalogService`: laboratorio y
 * gabinete comparten forma hoy y pueden divergir mañana sin un `if kind`.
 */
export abstract class StudyImportService {
  protected abstract readonly config: StudyImportConfig;

  constructor(
    protected readonly prisma: PrismaService,
    protected readonly auditService: AuditService,
    protected readonly i18n: I18nService,
  ) {}

  async template(
    user: AuthUser,
    locale: Locale = "es",
  ): Promise<{ body: Buffer; contentType: string; filename: string }> {
    const { estudios, impuestos } = await this.prisma.withTenantContext(
      user.tenantId,
      async (tx) => ({
        estudios: await this.config.delegate(tx).findMany({ orderBy: { code: "asc" } }),
        impuestos: await loadTaxGroupIndex(tx, user.tenantId),
      }),
    );
    const filas = estudios.map((e) => [
      e.code,
      e.name ?? "",
      e.description ?? "",
      e.cost?.toString() ?? "",
      e.price?.toString() ?? "",
      // Vacío = hereda el default; el código solo cuando hay override.
      (e.taxGroupId === null || e.taxGroupId === undefined
        ? undefined
        : impuestos.codeById.get(e.taxGroupId)) ?? "",
    ]);
    const ejemplo = [...this.config.ejemplo, impuestos.defaultCode ?? ""];
    return await serializeSpreadsheet(
      [localizeHeaders(COLUMNAS, locale), ...(filas.length > 0 ? filas : [ejemplo])],
      "xlsx",
      {
        sheetName: spreadsheetSheetName(this.config.sheetName, locale),
        filenameBase: spreadsheetFilenameBase(this.config.filenameBase, locale),
        numericColumns: NUMERICAS,
      },
    );
  }

  async run(
    user: AuthUser,
    content: string,
    options: { dryRun: boolean; skipErrors: boolean; locale: Locale },
    meta: RequestMeta,
  ): Promise<StudyImportReport> {
    const { header, rows } = await readImportWorkbook(content, {
      maxBytes: MAX_IMPORT_BYTES,
      messages: {
        tooLarge: "medical_clinic.import_too_large",
        unreadable: "medical_clinic.import_unreadable",
        empty: "medical_clinic.import_empty",
      },
    });

    const impuestos = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      loadTaxGroupIndex(tx, user.tenantId),
    );
    const errors: ImportRowError[] = [];
    const leidas: Omit<FilaLeida, "existing">[] = [];
    const vistos = new Set<string>();

    rows.forEach((cells, index) => {
      // +2: la fila 1 es el encabezado y Excel cuenta desde 1.
      const rowNumber = index + 2;
      const value = (column: string) => (cells[header.indexOf(column)] ?? "").trim();
      // F9-SUPPCAT-01: en MAYÚSCULAS antes de buscar el existente, o `abc` duplicaría a `ABC`.
      const code = normalizeCode(value("codigo"));
      const name = value("nombre");
      // Todo error lleva su código: es lo que permite encontrar la fila en el
      // Excel sin contar renglones.
      const conCodigo = (error: ImportRowError): ImportRowError =>
        code ? { ...error, itemCode: code } : error;

      if (!code || !name) {
        errors.push(
          conCodigo({ row: rowNumber, message: "medical_clinic.import_missing_required" }),
        );
        return;
      }
      if (vistos.has(code)) {
        errors.push(
          conCodigo({
            row: rowNumber,
            field: "codigo",
            message: "medical_clinic.import_duplicate_code",
          }),
        );
        return;
      }
      vistos.add(code);

      const largo = LARGOS.find(
        ({ column, max }) => (column === "codigo" ? code : value(column)).length > max,
      );
      if (largo) {
        errors.push(conCodigo({ row: rowNumber, field: largo.column, message: largo.message }));
        return;
      }

      const dinero: { costo: number | null; precio: number | null } = { costo: null, precio: null };
      for (const column of ["costo", "precio"] as const) {
        const raw = value(column);
        if (!raw) {
          continue;
        }
        const monto = Number(raw.replace(",", "."));
        if (
          !Number.isFinite(monto) ||
          monto < 0 ||
          monto > MONEY_MAX ||
          !hasValidMoneyScale(monto)
        ) {
          errors.push(
            conCodigo({
              row: rowNumber,
              field: column,
              message: "medical_clinic.import_invalid_money",
            }),
          );
          return;
        }
        dinero[column] = monto;
      }

      const impuesto = resolveTaxGroupCode(impuestos, value("impuesto"));
      if (impuesto.kind === "unknown") {
        errors.push(
          conCodigo({ row: rowNumber, field: "impuesto", message: "catalogs.tax_group_unknown" }),
        );
        return;
      }

      leidas.push({
        row: rowNumber,
        code,
        name,
        description: value("descripcion") || null,
        cost: dinero.costo,
        price: dinero.precio,
        taxGroupId: impuesto.kind === "group" ? impuesto.id : null,
      });
    });

    const existentes = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.config.delegate(tx).findMany({
        where: { code: { in: leidas.map((f) => f.code) } },
        select: { id: true, code: true, cost: true, price: true },
      }),
    );
    const decimal = (monto: { toString(): string } | null | undefined) =>
      monto === null || monto === undefined ? null : new Prisma.Decimal(monto.toString());
    const porCodigo = new Map<string, Existente>(
      existentes.map((e) => [e.code, { id: e.id, cost: decimal(e.cost), price: decimal(e.price) }]),
    );
    const importables: FilaLeida[] = leidas.map((f) => ({
      ...f,
      existing: porCodigo.get(f.code) ?? null,
    }));

    const created = importables.filter((f) => f.existing === null).length;
    const updated = importables.length - created;
    const report: StudyImportReport = {
      valid: importables.length,
      failed: errors.length,
      created,
      updated,
      errors: translateImportErrors(this.i18n, errors, options.locale),
      applied: false,
    };

    if (options.dryRun || (errors.length > 0 && !options.skipErrors)) {
      return report;
    }

    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const modelo = this.config.delegate(tx);
      // Los nuevos, de una sola vez: de uno en uno, un archivo de miles de
      // renglones retenía la conexión y se acercaba al tope de la transacción.
      const nuevos = importables.filter((fila) => fila.existing === null);
      if (nuevos.length > 0) {
        await modelo.createMany({
          data: nuevos.map((fila) => ({
            tenantId: user.tenantId,
            code: fila.code,
            name: fila.name,
            description: fila.description,
            cost: fila.cost,
            price: fila.price,
            taxGroupId: fila.taxGroupId,
            createdBy: user.userId,
          })),
        });
      }
      for (const fila of importables) {
        if (fila.existing === null) continue;
        // El código NO se toca: es la llave por la que se reconoció la fila.
        await modelo.update({
          where: { id: fila.existing.id },
          data: {
            name: fila.name,
            description: fila.description,
            ...(fila.cost !== null ? { cost: fila.cost } : {}),
            ...(fila.price !== null ? { price: fila.price } : {}),
            // Vacío = hereda: se escribe NULL a propósito (ver resolveTaxGroupCode).
            taxGroupId: fila.taxGroupId,
          },
        });
      }

      const { antes, despues } = cambiosDeMonto(importables);
      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: `medical_clinic.${this.config.resource}.imported`,
        resourceType: this.config.resource,
        before: { prices: antes },
        after: { created, updated, failed: errors.length, prices: despues },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });

    return { ...report, applied: true };
  }
}

@Injectable()
export class LabStudyImportService extends StudyImportService {
  protected readonly config: StudyImportConfig = {
    resource: "lab_study",
    sheetName: "Estudios de laboratorio",
    filenameBase: "estudios-laboratorio",
    ejemplo: ["BH", "Biometría hemática", "", "120", "350"],
    delegate: (tx) => tx.medicalClinicLabStudy as unknown as ImportDelegate,
  };

  // El constructor explícito NO es ceremonia: sin él, Nest no ve los
  // `design:paramtypes` del padre en la subclase decorada y las dependencias
  // llegan `undefined` (mismo motivo por el que `LabStudiesService` lo
  // declara). Se paga con un 500 al primer uso, que ningún unit test ve
  // porque ahí la clase se construye a mano.
  constructor(prisma: PrismaService, auditService: AuditService, i18n: I18nService) {
    super(prisma, auditService, i18n);
  }
}

@Injectable()
export class DiagnosticStudyImportService extends StudyImportService {
  protected readonly config: StudyImportConfig = {
    resource: "diagnostic_study",
    sheetName: "Estudios diagnósticos",
    filenameBase: "estudios-diagnosticos",
    ejemplo: ["RXT", "Radiografía de tórax", "", "300", "650"],
    delegate: (tx) => tx.medicalClinicDiagnosticStudy as unknown as ImportDelegate,
  };

  // El constructor explícito NO es ceremonia: sin él, Nest no ve los
  // `design:paramtypes` del padre en la subclase decorada y las dependencias
  // llegan `undefined` (mismo motivo por el que `LabStudiesService` lo
  // declara). Se paga con un 500 al primer uso, que ningún unit test ve
  // porque ahí la clase se construye a mano.
  constructor(prisma: PrismaService, auditService: AuditService, i18n: I18nService) {
    super(prisma, auditService, i18n);
  }
}
