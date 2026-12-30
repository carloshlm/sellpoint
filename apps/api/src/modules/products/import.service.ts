import {
  BadRequestException,
  ConflictException,
  Injectable,
  PayloadTooLargeException,
} from "@nestjs/common";
import {
  getUnit,
  type Locale,
  normalizeCode,
  PRODUCT_NAME_MAX,
  VARIANT_NAME_MAX,
} from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { spreadsheetFilenameBase, spreadsheetSheetName } from "../../common/spreadsheet/filenames";
import {
  canonicalHeader,
  localizeHeaders,
  yesNoLabel,
} from "../../common/spreadsheet/import-headers";
import {
  parseSpreadsheet,
  SpreadsheetBusyException,
  type SpreadsheetFormat,
  SpreadsheetLimitError,
  serializeSpreadsheet,
} from "../../common/spreadsheet/spreadsheet";
import { limitErrorBody } from "../../common/spreadsheet/spreadsheet-limits";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import {
  customHeaderLabels,
  loadTaxGroupIndex,
  resolveCustomColumns,
  resolveTaxGroupCode,
  type TaxGroupIndex,
  templateNumericColumns,
} from "../catalogs/import-engine";
import { type FieldDefinition, validateRecordAttributes } from "../catalogs/validate-attributes";
import { PRODUCTS_CATALOG_KEY } from "../tenants/role-catalog";
import {
  type BarcodeContribution,
  BarcodeContributionService,
} from "./barcode-contribution.service";
import { barcodeProblem, contributionOf } from "./barcode-rules";
import {
  basePresentationName,
  baseUnitLocks,
  derivesFractionalInput,
  followBaseUnitChange,
} from "./base-unit";
import {
  codeOwnersIn,
  codeTakenArgs,
  codeTakenMessage,
  type Duenos,
  firstCodeClash,
  lockCatalogCodes,
  takenInSameColumn,
} from "./catalog-codes";
import type { CreateProductDto } from "./dto/upsert-product.dto";
import { sellsFromFirstPrice } from "./first-price";
import {
  canonicalModelHeader,
  type ExistingModel,
  MODEL_COLUMNS,
  ModelRowResolver,
  modelCellsOf,
  modelExample,
  modelHeaderLabels,
  type PendingModelRow,
  readModelCells,
} from "./import/model-columns";
import { hasValidMoneyScale, MONEY_MAX } from "./money";
import { ProductModelsService } from "./product-models.service";

/** 5 MB de contenido REAL (ya decodificado, no en base64). */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

// El orden lo dictó Carlos (2026-09-01): espeja el formulario de producto.
// `sku`/`precio`/`costo` conservan su clave — los archivos ya descargados y
// el parser leen por NOMBRE de encabezado, y renombrarlas rompería ambos.
const STANDARD_COLUMNS = [
  "codigo_de_barras",
  "sku",
  "nombre",
  "unidad_base",
  "costo",
  "precio",
  "stock_minimo",
  "ubicacion",
  "controla_lotes",
  "es_compuesto",
  // F4-TAX-11: el CÓDIGO del grupo; vacío = el default del negocio.
  "impuesto",
] as const;

/**
 * Las que en el xlsx van como NÚMERO, para que Excel las sume (Carlos,
 * 2026-10-31). Todo lo demás —el código de barras y el sku con sus ceros, la
 * ubicación, los sí/no, el código de impuesto— va como texto.
 */
const NUMERIC_COLUMNS = ["costo", "precio", "stock_minimo"] as const;

export interface ImportRowError {
  row: number;
  /** Ya TRADUCIDO al salir del service. */
  message: string;
  field?: string;
  /** Clave i18n cruda, para que el front discrimine sin parsear texto. */
  code?: string;
  /**
   * El código interno (sku) de la fila, cuando lo trae. «Fila 2» obliga a
   * contar renglones en el Excel; con el código, la fila se encuentra con un
   * Ctrl+F (Carlos, 2026-09-01). Ausente —no vacío— cuando la fila no lo tiene.
   */
  itemCode?: string;
}

export interface ImportReport {
  valid: number;
  failed: number;
  errors: ImportRowError[];
  /** Filas que se van a crear / se crearon. */
  created: number;
  /** Filas que actualizan un producto que YA existe (round-trip). */
  updated: number;
  imported: number;
}

/**
 * Traducción entre lo que ve el humano (el **código** del registro) y lo que se
 * guarda (su **id**). El id se queda como está en `attributes`: es estable ante
 * renombres, mientras que el código es justamente lo que el tenant puede
 * cambiar. La planilla es la frontera con la persona, así que la conversión
 * vive acá y no en el modelo.
 */
interface LookupIndex {
  /** id → código, para escribir la plantilla. */
  codeById: Map<string, string>;
  /** código exacto → id. */
  idByCode: Map<string, string>;
  /** código en minúsculas → id, o `null` si dos códigos colisionan al bajarlos. */
  idByLowerCode: Map<string, string | null>;
}

/**
 * Una celda de sí/no de la planilla. Acepta las formas que de verdad escribe
 * la gente —y las que emite Excel según el idioma— porque rechazar "SI" por no
 * ser "true" sería pedirle al usuario que hable como la base de datos.
 *
 * Vacío devuelve `null` y NO es `false`: "no vino el dato" y "vino que no" son
 * cosas distintas. Confundirlas apagaría el control de lote de todo producto
 * cuya planilla simplemente no traiga la columna.
 */
function parseBooleanCell(raw: string): boolean | null {
  const value = raw.trim().toLowerCase();
  if (value === "") {
    return null;
  }
  return ["si", "sí", "yes", "true", "1", "x", "verdadero"].includes(value);
}

interface ParsedRow {
  row: number;
  sku: string;
  name: string;
  baseUnit: string;
  /**
   * F10-BULK-15: `false` = la celda de unidad vino vacía. En un producto que
   * ya existe eso es «sin cambio», como en el precio y la ubicación.
   */
  baseUnitGiven: boolean;
  stockMin: number;
  price: number | null;
  cost: number | null;
  /** `null` = la columna no vino: NO se toca lo que ya estaba. */
  tracksLots: boolean | null;
  isComposite: boolean | null;
  barcode: string | null;
  location: string | null;
  /** F4-TAX-11: null = hereda el default (la celda vino vacía). */
  taxGroupId: string | null;
  attributes: Record<string, unknown>;
  /**
   * F10-VARIANT-07: la variante que describe el renglón, si trae modelo.
   * `isNew` es `false` cuando la combinación ya es del modelo con ese mismo
   * código interno: entonces el renglón la actualiza como a cualquier producto.
   */
  variant: { modelCode: string; values: string[]; isNew: boolean } | null;
  existingId: string | null;
}

/**
 * F2-IMPORT — plantilla, validación previa e importación. CSV y XLSX.
 *
 * ── La plantilla trae los productos existentes (Carlos, 2026-08-16) ──────
 * Descargarla vacía servía para dar de alta, pero no para CORREGIR: un negocio
 * con 400 productos que quiere retocar precios tenía que escribirlos de nuevo.
 * Ahora la plantilla ES el catálogo, y eso obliga a una decisión:
 *
 * **la importación pasó a ser UPSERT.** Un SKU que ya existe ACTUALIZA en vez
 * de fallar con 409. Sin eso, bajar la plantilla y volver a subirla —el flujo
 * que se pidió— fallaría en TODAS las filas. El reporte separa `created` de
 * `updated` para que el usuario vea qué va a pasar antes de confirmar.
 */
@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly i18n: I18nService,
    private readonly entitlements: EntitlementsService,
    private readonly contribution: BarcodeContributionService,
    private readonly models: ProductModelsService,
  ) {}

  /**
   * F2-IMPORT-01. Columnas = campos VIGENTES del catálogo; filas = productos
   * ya dados de alta. Descargar, editar y volver a subir es el camino
   * principal, no un truco.
   */
  async template(
    user: AuthUser,
    format: SpreadsheetFormat,
    locale: Locale = "es",
  ): Promise<{ body: Buffer; contentType: string; filename: string }> {
    const { header, rows, custom, numericColumns, withModels } = await this.catalogRows(
      user,
      locale,
    );
    const impuesto = rows.length > 0 ? "" : ((await this.taxIndex(user)).defaultCode ?? "");
    // F10-VARIANT-07: con el módulo, el ejemplo del producto suelto lleva vacías
    // las celdas del modelo, y otro renglón enseña una variante.
    const sinModelo = withModels ? MODEL_COLUMNS.map(() => "") : [];
    const variante = modelExample(locale);

    // Sin productos todavía, una fila de ejemplo: si no, nadie sabe si el
    // precio va con punto o con coma, ni qué se espera en "unidad_base".
    //
    // Es lo que separa a la PLANTILLA del reporte de catálogo (F5-CAT-03):
    // acá el archivo enseña un formato, allá informa lo que hay. Inventar un
    // «Paracetamol» en un reporte sería decir que existe un producto que
    // nadie dio de alta.
    const body =
      rows.length > 0
        ? rows
        : [
            [
              "7501001234560",
              "PAR-500",
              "Paracetamol 500mg",
              "unit",
              "9.00",
              "15.50",
              "0",
              "A-01-01",
              yesNoLabel(false, locale),
              yesNoLabel(false, locale),
              impuesto,
              ...sinModelo,
              ...custom.map(() => ""),
            ],
            ...(withModels
              ? [
                  [
                    "",
                    variante.sku,
                    variante.name,
                    "unit",
                    "120.00",
                    "249.00",
                    "0",
                    "",
                    yesNoLabel(false, locale),
                    yesNoLabel(false, locale),
                    impuesto,
                    ...variante.cells,
                    ...custom.map(() => ""),
                  ],
                ]
              : []),
          ];

    const encabezado = localizeHeaders(header, locale);
    if (withModels) {
      // Las columnas del modelo tienen su propia etiqueta en inglés.
      encabezado.splice(
        STANDARD_COLUMNS.length,
        MODEL_COLUMNS.length,
        ...modelHeaderLabels(locale),
      );
    }

    return serializeSpreadsheet([encabezado, ...body], format, {
      // Sin esto caía en el nombre de hoja por defecto, que es «Productos»
      // para todo el mundo (Carlos, 2026-09-12).
      sheetName: spreadsheetSheetName("Productos", locale),
      filenameBase: spreadsheetFilenameBase("productos", locale),
      numericColumns,
    });
  }

  /**
   * El catálogo como filas, con sus campos dinámicos resueltos a códigos
   * legibles. Solo los productos ACTIVOS: uno desactivado ya no sale en el
   * catálogo (S7.4), y estos archivos son el catálogo. Un archivo de antes que
   * lo nombre se importa como siempre: `run` lo encuentra por su código.
   *
   * Lo comparten la plantilla de importación (F2) y el reporte de catálogo
   * (F5-CAT-03) para que las columnas no puedan divergir: si fueran dos
   * listas, un día dirían cosas distintas y lo exportado dejaría de poder
   * reimportarse.
   */
  async catalogRows(
    user: AuthUser,
    locale: Locale = "es",
  ): Promise<{
    header: string[];
    rows: string[][];
    custom: string[];
    numericColumns: number[];
    /** F10-VARIANT-07: si trae las columnas del modelo, después de las estándar. */
    withModels: boolean;
  }> {
    const fields = await this.loadFields(user);
    const active = fields.filter((field) => !field.isArchived);
    const custom = active.map((field) => field.key);
    const withModels = await this.usesModels(user);
    const standard = withModels ? [...STANDARD_COLUMNS, ...MODEL_COLUMNS] : [...STANDARD_COLUMNS];
    // El encabezado lleva la ETIQUETA de hoy; `custom` sigue siendo la key,
    // que es de dónde se leen los datos (Carlos, 2026-09-12).
    const header = [...standard, ...customHeaderLabels(active)];
    const lookups = await this.loadLookupIndexes(user, active);

    const products = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.product.findMany({
        where: { isActive: true },
        orderBy: { sku: "asc" },
        include: {
          presentations: {
            where: { isDefaultSale: true },
            select: { price: true, cost: true, barcode: true },
            take: 1,
          },
          taxGroup: { select: { code: true } },
          model: { select: { code: true, name: true, axis1Name: true, axis2Name: true } },
        },
      }),
    );

    const rows = products.map((product) => {
      const attributes = (product.attributes ?? {}) as Record<string, unknown>;
      const base = product.presentations[0];
      return [
        base?.barcode ?? "",
        product.sku,
        product.name,
        product.baseUnit,
        base?.cost?.toString() ?? "",
        base?.price?.toString() ?? "",
        product.stockMin.toString(),
        product.location ?? "",
        yesNoLabel(product.tracksLots, locale),
        yesNoLabel(product.isComposite, locale),
        // Vacío = hereda el default; el código solo cuando hay override.
        product.taxGroup?.code ?? "",
        ...(withModels ? modelCellsOf(product) : []),
        ...custom.map((key) => {
          const value = attributes[key];
          if (value === undefined || value === null) {
            return "";
          }
          const index = lookups.get(key);
          if (!index) {
            return String(value);
          }
          // El id apunta a un registro que ya no está (borrado o inactivo): se
          // deja la celda vacía. Escribir el UUID sería mostrar basura, y
          // volver a subirlo la reviviría.
          return index.codeById.get(String(value)) ?? "";
        }),
      ];
    });

    return {
      header,
      rows,
      custom,
      numericColumns: templateNumericColumns(standard, NUMERIC_COLUMNS, active),
      withModels,
    };
  }

  async run(
    user: AuthUser,
    content: string,
    options: {
      format: SpreadsheetFormat;
      dryRun: boolean;
      skipErrors: boolean;
      locale: Locale;
    },
    meta: RequestMeta,
  ): Promise<ImportReport> {
    // Se mide el contenido REAL: en base64 un archivo pesa ~33% más y el
    // límite terminaría siendo otro del que dice ser.
    const bytes =
      options.format === "xlsx"
        ? Buffer.from(content, "base64").byteLength
        : Buffer.byteLength(content, "utf8");
    if (bytes > MAX_IMPORT_BYTES) {
      // Diferido a propósito: procesar asíncrono exige un sistema de
      // notificaciones que todavía no existe (IMPLEMENTACION.md, F2).
      throw new PayloadTooLargeException({ message: "products.import_too_large" });
    }

    // Un archivo corrupto (o un .csv renombrado a .xlsx) hace fallar al parser
    // binario: es un problema del archivo del usuario, no del servidor.
    let rows: string[][];
    try {
      rows = await parseSpreadsheet(content, options.format);
    } catch (error) {
      if (error instanceof SpreadsheetBusyException) {
        throw error;
      }
      if (error instanceof SpreadsheetLimitError) {
        throw new BadRequestException(limitErrorBody(error));
      }
      throw new BadRequestException({ message: "products.import_unreadable" });
    }

    if (rows.length < 2) {
      throw new BadRequestException({ message: "products.import_empty" });
    }

    const fields = await this.loadFields(user);
    const active = fields.filter((field) => !field.isArchived);
    const knownKeys = new Set(active.map((f) => f.key));
    // F10-VARIANT-07: las columnas del modelo se leen solo con el módulo
    // encendido. Sin él, se ignoran como cualquier columna de más, y el
    // archivo que no las trae ni siquiera pregunta por el módulo.
    const crudos = rows[0]?.map((cell) => canonicalHeader(cell)) ?? [];
    const conModelos =
      crudos.some((cell) =>
        (MODEL_COLUMNS as readonly string[]).includes(canonicalModelHeader(cell)),
      ) && (await this.usesModels(user));
    // La etiqueta de hoy, su slug o la key histórica: las tres nombran la
    // misma columna, y todas se normalizan a la key.
    const { header, nameOf } = resolveCustomColumns(
      conModelos ? crudos.map(canonicalModelHeader) : crudos,
      active,
    );
    const lookups = await this.loadLookupIndexes(user, active);
    const impuestos = await this.taxIndex(user);
    const modelos = conModelos
      ? new ModelRowResolver(await this.existingModels(user, rows, header))
      : null;

    // `args` es insumo de la traducción de algunos mensajes; no sale en el reporte.
    const errors: (ImportRowError & { args?: Record<string, unknown> })[] = [];
    const parsed: Omit<ParsedRow, "existingId">[] = [];
    const seenSkus = new Set<string>();

    for (let index = 1; index < rows.length; index += 1) {
      // +1 porque la fila 1 es el encabezado: el número que se reporta es el
      // que el usuario ve en su planilla.
      const rowNumber = index + 1;
      const cells = rows[index] ?? [];
      const value = (column: string) => (cells[header.indexOf(column)] ?? "").trim();

      // F9-SUPPCAT-01: en MAYÚSCULAS antes de buscar el existente, o `abc` duplicaría a `ABC`.
      let sku = normalizeCode(value("sku"));
      let name = value("nombre");

      // F10-VARIANT-07: un renglón con modelo es una variante. Su código
      // interno y su nombre, si vienen vacíos, salen del modelo y sus valores.
      // Un renglón sin modelo sigue igual que siempre.
      let variant: ParsedRow["variant"] = null;
      let pendiente: PendingModelRow | null = null;
      const celdasDelModelo = modelos === null ? null : readModelCells(value);
      if (modelos !== null && celdasDelModelo !== null) {
        const resuelto = modelos.resolve(celdasDelModelo, { sku, name });
        if (!resuelto.ok) {
          const { itemCode, ...error } = resuelto.error;
          const codigo = itemCode ?? sku;
          errors.push({ row: rowNumber, ...error, ...(codigo ? { itemCode: codigo } : {}) });
          continue;
        }
        sku = resuelto.row.sku;
        name = resuelto.row.name;
        variant = {
          modelCode: resuelto.row.modelCode,
          values: resuelto.row.values,
          isNew: resuelto.row.isNew,
        };
        pendiente = resuelto.pending;
      }

      // Todo error de esta fila lleva su código, si lo hay: es lo que permite
      // encontrarla en el Excel sin contar renglones.
      const conCodigo = (error: ImportRowError): ImportRowError =>
        sku ? { ...error, itemCode: sku } : error;

      if (!sku || !name) {
        errors.push(conCodigo({ row: rowNumber, message: "products.import_missing_required" }));
        continue;
      }

      // Duplicado DENTRO del archivo: sigue siendo error aunque ahora exista
      // el upsert — dos filas con el mismo SKU es una planilla mal armada, no
      // una intención.
      if (seenSkus.has(sku)) {
        errors.push(
          conCodigo({ row: rowNumber, field: "sku", message: "products.import_duplicate_sku" }),
        );
        continue;
      }
      seenSkus.add(sku);

      const unidadEscrita = value("unidad_base");
      const baseUnit = unidadEscrita || "unit";
      if (!getUnit(baseUnit)) {
        errors.push(
          conCodigo({ row: rowNumber, field: "unidad_base", message: "products.unknown_unit" }),
        );
        continue;
      }

      const attributes: Record<string, unknown> = {};
      let lookupError: ImportRowError | null = null;
      for (const column of header) {
        if (!knownKeys.has(column)) {
          continue;
        }
        const raw = value(column);
        if (!raw) {
          continue;
        }

        const index = lookups.get(column);
        if (index) {
          // En la planilla va el CÓDIGO del subcatálogo, nunca el id. Se
          // traduce acá: adentro se sigue guardando el id.
          const resolved = resolveLookupCode(index, raw);
          if (!resolved) {
            lookupError = {
              row: rowNumber,
              field: nameOf(column),
              message: "catalogs.lookup_value_not_found",
            };
            break;
          }
          attributes[column] = resolved;
          continue;
        }

        const field = fields.find((item) => item.key === column);
        attributes[column] = field?.fieldType === "number" ? Number(raw) : raw;
      }

      if (lookupError) {
        errors.push(conCodigo(lookupError));
        continue;
      }

      const attributeErrors = validateRecordAttributes(
        fields.filter((field) => knownKeys.has(field.key)),
        attributes,
      );
      if (attributeErrors.length > 0) {
        errors.push(
          conCodigo({
            row: rowNumber,
            field: nameOf(attributeErrors[0]?.key ?? ""),
            message: attributeErrors[0]?.message ?? "products.invalid_attributes",
          }),
        );
        continue;
      }

      // Importes con más de dos decimales: la planilla es justamente donde más
      // fácil se cuelan (una división en Excel deja 12 decimales sin que nadie
      // los vea) y donde el redondeo silencioso de Postgres pasa más
      // desapercibido, porque nadie revisa 400 filas a ojo.
      const money: Record<string, number | null> = { precio: null, costo: null };
      let moneyError: ImportRowError | null = null;
      for (const column of ["precio", "costo"]) {
        const raw = value(column);
        if (!raw) {
          continue;
        }
        const amount = Number(raw);
        // F10-SEC2-22: la venta rechaza un precio negativo, pero la importación
        // lo dejaba pasar, y un costo negativo inflaba la utilidad de los
        // reportes. Servicios y estudios ya lo rechazaban.
        if (amount < 0) {
          moneyError = { row: rowNumber, field: column, message: "products.amount_negative" };
          break;
        }
        if (!hasValidMoneyScale(amount)) {
          // Se distingue el motivo: decir "2 decimales" cuando lo que no entra
          // es la magnitud manda al usuario a buscar en el lugar equivocado.
          const message =
            Math.abs(amount) > MONEY_MAX
              ? "products.amount_too_large"
              : "products.too_many_decimals";
          moneyError = { row: rowNumber, field: column, message };
          break;
        }
        money[column] = amount;
      }

      if (moneyError) {
        errors.push(conCodigo(moneyError));
        continue;
      }

      const impuesto = resolveTaxGroupCode(impuestos, value("impuesto"));
      if (impuesto.kind === "unknown") {
        errors.push(
          conCodigo({ row: rowNumber, field: "impuesto", message: "catalogs.tax_group_unknown" }),
        );
        continue;
      }

      // Pasó todas sus reglas: ahora sí, su combinación es del modelo.
      if (pendiente !== null) {
        modelos?.commit(pendiente);
      }

      parsed.push({
        row: rowNumber,
        sku,
        name,
        baseUnit,
        baseUnitGiven: unidadEscrita !== "",
        stockMin: Number(value("stock_minimo")) || 0,
        price: money.precio ?? null,
        cost: money.costo ?? null,
        tracksLots: parseBooleanCell(value("controla_lotes")),
        isComposite: parseBooleanCell(value("es_compuesto")),
        barcode: value("codigo_de_barras") || null,
        location: value("ubicacion") || null,
        taxGroupId: impuesto.kind === "group" ? impuesto.id : null,
        attributes,
        variant,
      });
    }

    // Qué SKUs ya existen: define quién se crea y quién se actualiza.
    const existing = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.product.findMany({
        where: { sku: { in: parsed.map((item) => item.sku) } },
        select: {
          id: true,
          sku: true,
          name: true,
          baseUnit: true,
          tracksLots: true,
          presentations: {
            where: { isDefaultSale: true },
            select: { id: true, barcode: true, factor: true },
            take: 1,
          },
        },
      }),
    );
    const idBySku = new Map(existing.map((product) => [product.sku, product.id]));
    // El código que la presentación base ya tiene: volver a subir la planilla
    // de siempre no castiga un código de antes de la regla (2026-10-30).
    const baseBySku = new Map(existing.map((product) => [product.sku, product.presentations[0]]));
    const unidadBySku = new Map(existing.map((product) => [product.sku, product.baseUnit]));
    const nombreBySku = new Map(existing.map((product) => [product.sku, product.name]));
    const conId: ParsedRow[] = parsed.map((item) => {
      const existingId = idBySku.get(item.sku) ?? null;
      // F10-BULK-15: la celda vacía conserva la unidad del producto que ya
      // existe. Antes lo volvía pieza: una hoja de solo precios convertía el
      // queso en kilos a piezas (o, con historial, rebotaba por el candado).
      const unidadActual = unidadBySku.get(item.sku);
      return {
        ...item,
        existingId,
        baseUnit:
          !item.baseUnitGiven && existingId !== null && unidadActual !== undefined
            ? unidadActual
            : item.baseUnit,
      };
    });

    // F10-MANFIX-06 — encender el control por lote es de Plus, también por
    // planilla: la importación escribe con `tx.product` DIRECTO y no pasa por
    // el candado de `ProductsService`. Solo se marca la fila que ENCIENDE (un
    // producto nuevo con «sí», o uno existente que no lo llevaba): la
    // plantilla de un negocio que bajó de Plus trae «sí» en los productos que
    // ya lo llevan, y volver a subirla no enciende nada. El plan se consulta
    // solo si alguna fila enciende.
    const yaConLote = new Set(
      existing.filter((product) => product.tracksLots).map((product) => product.id),
    );
    const encienden = conId.filter(
      (item) =>
        item.tracksLots === true && (item.existingId === null || !yaConLote.has(item.existingId)),
    );
    const lotesFueraDelPlan =
      encienden.length > 0 && !(await this.entitlements.resolve(user.tenantId)).features.lots;
    const enciendenSinPlan = new Set(lotesFueraDelPlan ? encienden.map((item) => item.row) : []);

    // La importación escribe con `tx.product.update` DIRECTO, así que no pasa
    // por la guarda de `ProductsService.update`. Sin esto, una planilla podría
    // apagar el control de lote de un producto CON saldo y romper en silencio
    // la invariante `Σ stock_lots == stock_by_warehouse` — justo lo que el 409
    // del formulario evita. El error va POR FILA, como todo en la importación.
    const apagando = conId.filter((item) => item.tracksLots === false && item.existingId !== null);
    const bloqueados = new Set<string>();
    if (apagando.length > 0) {
      const ids = apagando.map((item) => item.existingId as string);
      const conSaldo = await this.prisma.withTenantContext(user.tenantId, (tx) =>
        tx.stockLot.findMany({
          where: { quantity: { gt: 0 }, lot: { productId: { in: ids } } },
          select: { lot: { select: { productId: true } } },
        }),
      );
      for (const row of conSaldo) {
        bloqueados.add(row.lot.productId);
      }
    }

    // F10-PRESCODE: ni el sku de un producto nuevo ni un código de barras que
    // cambia pueden ser el código interno de una presentación
    // (`catalog-codes.ts`). Una sola consulta para todo el archivo.
    const duenosDeCodigos = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      codeOwnersIn(tx, user.tenantId, conId.flatMap(codigosQueSeEscriben)),
    );

    // F10-BULK-15 — la planilla escribe `baseUnit` con `tx.product.update`
    // DIRECTO, así que el candado de `ProductsService.update` tampoco la
    // cubría: una hoja podía reinterpretar todo el historial de un producto.
    // Misma regla que el formulario (`base-unit.ts`), por fila y solo para los
    // productos existentes cuya unidad CAMBIA: volver a subir la de siempre
    // no pide nada.
    const unidadDeAntes = new Map(existing.map((product) => [product.id, product.baseUnit]));
    const cambianDeUnidad = conId.flatMap((item) =>
      item.existingId !== null && item.baseUnit !== unidadDeAntes.get(item.existingId)
        ? [item.existingId]
        : [],
    );
    const candadosDeUnidad =
      cambianDeUnidad.length > 0
        ? await this.prisma.withTenantContext(user.tenantId, (tx) =>
            baseUnitLocks(tx, cambianDeUnidad),
          )
        : new Map<string, string>();

    const importable: ParsedRow[] = [];
    for (const item of conId) {
      // F10-VARIANT-07: un producto que ya existe no se vuelve variante de un
      // modelo por planilla. Su código interno es el de otro producto.
      if (item.variant?.isNew === true && item.existingId !== null) {
        errors.push({
          row: item.row,
          field: "sku",
          message: "products.import_model_not_variant",
          itemCode: item.sku,
        });
        continue;
      }
      // La planilla no pasa por los DTO: el tope del nombre se aplica aquí, y
      // solo si CAMBIA. La plantilla trae los productos con su nombre de hoy, y
      // subirla de vuelta no puede pedir que se acorten los de antes del tope.
      const topeDelNombre = item.variant === null ? PRODUCT_NAME_MAX : VARIANT_NAME_MAX;
      if (item.name.length > topeDelNombre && item.name !== nombreBySku.get(item.sku)) {
        errors.push({
          row: item.row,
          field: "nombre",
          message: "validation.max_length",
          args: { max: topeDelNombre },
          itemCode: item.sku,
        });
        continue;
      }
      if (item.existingId !== null && bloqueados.has(item.existingId)) {
        errors.push({
          row: item.row,
          field: "controla_lotes",
          message: "products.lots_in_stock",
          itemCode: item.sku,
        });
        continue;
      }
      if (enciendenSinPlan.has(item.row)) {
        errors.push({
          row: item.row,
          field: "controla_lotes",
          message: "products.lots_not_in_plan",
          itemCode: item.sku,
        });
        continue;
      }
      // Carlos (2026-10-30): la planilla no pasa por los DTO, así que la regla
      // del código de barras se aplica aquí, por fila. Solo si el código CAMBIA.
      const codigoDeAntes =
        item.existingId === null ? null : (baseBySku.get(item.sku)?.barcode ?? null);
      const problema =
        item.barcode !== null && item.barcode !== codigoDeAntes
          ? barcodeProblem(item.barcode)
          : null;
      if (problema !== null) {
        errors.push({
          row: item.row,
          field: "codigo_de_barras",
          message: problema,
          itemCode: item.sku,
        });
        continue;
      }
      const choque = choqueDeCodigo(item, baseBySku.get(item.sku), duenosDeCodigos);
      if (choque !== null) {
        errors.push({
          row: item.row,
          field: choque.field,
          message: choque.message,
          ...(choque.args && { args: choque.args }),
          itemCode: item.sku,
        });
        continue;
      }
      const candado = item.existingId === null ? undefined : candadosDeUnidad.get(item.existingId);
      if (candado !== undefined) {
        errors.push({ row: item.row, field: "unidad_base", message: candado, itemCode: item.sku });
        continue;
      }
      importable.push(item);
    }

    const created = importable.filter((item) => !item.existingId).length;
    const updated = importable.length - created;

    const report: ImportReport = {
      valid: importable.length,
      failed: errors.length,
      // Traducidos ACÁ y no en el front: el dry-run responde 200, así que su
      // reporte no pasa por el filtro de excepciones, y la ley del proyecto es
      // que el backend traduce (la infra i18n sirve a cualquier cliente del
      // API, no solo a la SPA — ver `all-exceptions.filter.ts`).
      errors: errors.map(({ args, ...rowError }) => ({
        ...rowError,
        message: this.translate(rowError.message, options.locale, args),
        // `code` mantiene la clave cruda: el front discrimina por ella sin
        // parsear texto, mismo contrato que el filtro de excepciones.
        code: rowError.message,
      })),
      created,
      updated,
      imported: 0,
    };

    if (options.dryRun) {
      return report;
    }

    // Sin `skipErrors` es todo o nada: importar la mitad de un archivo con
    // errores deja al usuario sin saber qué quedó adentro.
    if (errors.length > 0 && !options.skipErrors) {
      throw new BadRequestException({ message: "products.import_has_errors", report });
    }

    // F10-VARIANT-07: las variantes nuevas, agrupadas por su modelo en el
    // orden del archivo. Una con lote nace por el alta de un producto, que
    // pide el plan leído ANTES de abrir la transacción (`planForCreate`).
    const variantesNuevas = variantsByModel(importable);
    const planDeVariantes = [...variantesNuevas.values()].some((filas) =>
      filas.some((fila) => fila.item.tracksLots === true),
    )
      ? await this.entitlements.resolve(user.tenantId)
      : null;

    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      // F10-PRESCODE: la revisión de arriba corrió en OTRA transacción. Con el
      // candado de los códigos tomado se repite: un código de presentación
      // guardado entre la revisión y esta escritura no puede colarse como
      // sku ni como código de barras (lo encontró el verificador). Si pasa,
      // la importación entera rebota, como cualquier choque del formulario.
      await lockCatalogCodes(tx, user.tenantId);
      const duenosAhora = await codeOwnersIn(
        tx,
        user.tenantId,
        importable.flatMap(codigosQueSeEscriben),
      );
      for (const item of importable) {
        const choque = choqueDeCodigo(item, baseBySku.get(item.sku), duenosAhora);
        if (choque !== null) {
          throw new ConflictException({
            message: choque.message,
            ...(choque.args && { args: choque.args }),
          });
        }
      }

      // F10-BULK-15: el candado de la unidad base se repite aquí, contra la
      // unidad que cada producto tiene AHORA. Un movimiento, un saldo o una
      // composición que llegó entre la revisión y esta escritura no deja colar
      // el cambio: la importación entera rebota, como con los códigos.
      const existentes = importable.flatMap((item) =>
        item.existingId === null ? [] : [item.existingId],
      );
      const unidadAhora = new Map(
        existentes.length === 0
          ? []
          : (
              await tx.product.findMany({
                where: { id: { in: existentes } },
                select: { id: true, baseUnit: true },
              })
            ).map((product) => [product.id, product.baseUnit]),
      );
      const cambianAhora = importable.flatMap((item) => {
        const anterior = item.existingId === null ? undefined : unidadAhora.get(item.existingId);
        return anterior !== undefined && anterior !== item.baseUnit
          ? [item.existingId as string]
          : [];
      });
      const candadosAhora = await baseUnitLocks(tx, cambianAhora);
      for (const id of cambianAhora) {
        const candado = candadosAhora.get(id);
        if (candado !== undefined) {
          throw new ConflictException({ message: candado });
        }
      }

      for (const item of importable) {
        // Las variantes nuevas nacen después, con su modelo.
        if (item.variant !== null && item.existingId === null) {
          continue;
        }
        if (item.existingId) {
          const unidadAnterior = unidadAhora.get(item.existingId);
          // El SKU no se toca: es la LLAVE por la que se reconoció la fila.
          await tx.product.update({
            where: { id: item.existingId },
            data: {
              name: item.name,
              baseUnit: item.baseUnit,
              stockMin: item.stockMin,
              // `null` = la columna no vino: no se toca lo que ya estaba.
              ...(item.tracksLots !== null ? { tracksLots: item.tracksLots } : {}),
              ...(item.isComposite !== null ? { isComposite: item.isComposite } : {}),
              ...(item.location !== null ? { location: item.location } : {}),
              // Vacío = hereda: se escribe NULL a propósito (ver resolveTaxGroupCode).
              taxGroupId: item.taxGroupId,
              attributes: item.attributes as Prisma.InputJsonValue,
            },
          });

          // F10-BULK-14: si la unidad cambió (sin historial), la presentación
          // base la acompaña, con la misma regla que el formulario.
          if (unidadAnterior !== undefined && unidadAnterior !== item.baseUnit) {
            await followBaseUnitChange(tx, item.existingId, {
              from: unidadAnterior,
              to: item.baseUnit,
              locale: options.locale,
            });
          }

          // Precio y costo viven en la presentación predeterminada: se
          // actualiza esa, no se crea otra (misma regla que el form).
          const base = await tx.productPresentation.findFirst({
            where: { productId: item.existingId, isDefaultSale: true },
            select: { id: true, price: true, isDefaultSale: true },
          });
          if (base && (item.price !== null || item.cost !== null || item.barcode !== null)) {
            await tx.productPresentation.update({
              where: { id: base.id },
              data: {
                ...(item.price !== null ? { price: item.price } : {}),
                ...sellsFromFirstPrice(base, item.price),
                ...(item.cost !== null ? { cost: item.cost } : {}),
                ...(item.barcode !== null ? { barcode: item.barcode } : {}),
              },
            });
          }
          continue;
        }

        const product = await tx.product.create({
          data: {
            tenantId: user.tenantId,
            sku: item.sku,
            name: item.name,
            baseUnit: item.baseUnit,
            stockMin: item.stockMin,
            tracksLots: item.tracksLots ?? false,
            isComposite: item.isComposite ?? false,
            ...(item.location !== null && { location: item.location }),
            taxGroupId: item.taxGroupId,
            attributes: item.attributes as Prisma.InputJsonValue,
          },
        });

        await tx.productPresentation.create({
          data: {
            tenantId: user.tenantId,
            productId: product.id,
            name: basePresentationName(item.baseUnit, options.locale),
            factor: 1,
            // Sin precio, solo para compras (ver `first-price.ts`).
            isSellable: item.price !== null,
            isDefaultSale: true,
            allowFractionalInput: derivesFractionalInput(item.baseUnit),
            price: item.price,
            cost: item.cost,
            ...(item.barcode !== null && { barcode: item.barcode }),
          },
        });
      }

      // F10-VARIANT-07: cada modelo nace o crece con sus variantes, cada una
      // por la MISMA alta que usa el API de modelos (invariante 5).
      for (const [code, filas] of variantesNuevas) {
        const modelo = modelos?.definition(code);
        if (modelo === undefined) {
          throw new Error(`import: la variante nombra un modelo que no se resolvió (${code})`);
        }
        await this.models.addVariantsInTransaction(tx, user, meta, planDeVariantes, {
          model: modelo,
          variants: filas.map(({ values, item }) => ({ values, product: variantProduct(item) })),
        });
      }

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "products.import",
        resourceType: "product",
        after: { created, updated, failed: errors.length },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });

    // Toda alta aporta al catálogo compartido, también la de una planilla
    // (Carlos, 2026-10-30). Después del COMMIT, y solo los códigos nuevos.
    const aportes = importable
      .filter(
        (item) =>
          item.barcode !== null && item.barcode !== (baseBySku.get(item.sku)?.barcode ?? null),
      )
      .map((item) =>
        contributionOf(
          item.barcode,
          item.name,
          item.existingId === null ? 1 : (baseBySku.get(item.sku)?.factor ?? 1),
        ),
      )
      .filter((aporte): aporte is BarcodeContribution => aporte !== null);
    await this.contribution.contribute(user.tenantId, user.locale, aportes);

    return { ...report, imported: importable.length };
  }

  /**
   * F10-VARIANT-07 — ¿están encendidos los modelos? Lo mismo que en el web:
   * el dueño encendió «Usar modelos con tallas y colores»
   * (`tenants.uses_variants`) y el plan trae el módulo `variants`. El
   * interruptor se lee primero: casi ningún negocio lo tiene encendido, y así
   * la plantilla de los demás no consulta el plan.
   */
  private async usesModels(user: AuthUser): Promise<boolean> {
    const negocio = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.tenant.findUnique({ where: { id: user.tenantId }, select: { usesVariants: true } }),
    );
    if (negocio?.usesVariants !== true) {
      return false;
    }
    const { modules } = await this.entitlements.resolve(user.tenantId);
    return modules.includes("variants");
  }

  /**
   * F10-VARIANT-07 — los modelos que nombra el archivo, con todas sus
   * variantes (también las archivadas: su combinación sigue ocupada), en una
   * sola consulta. En el orden en que nacieron, como los lee el modelo.
   */
  private async existingModels(
    user: AuthUser,
    rows: string[][],
    header: string[],
  ): Promise<ExistingModel[]> {
    const columna = header.indexOf("codigo_de_modelo");
    if (columna === -1) {
      return [];
    }
    const codigos = [
      ...new Set(rows.slice(1).map((cells) => normalizeCode(cells[columna] ?? ""))),
    ].filter((codigo) => codigo !== "");
    if (codigos.length === 0) {
      return [];
    }

    const modelos = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.productModel.findMany({
        where: { tenantId: user.tenantId, code: { in: codigos } },
        select: {
          id: true,
          code: true,
          name: true,
          axis1Name: true,
          axis2Name: true,
          variants: {
            select: { sku: true, variantValue1: true, variantValue2: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          },
        },
      }),
    );
    return modelos.map((modelo) => {
      const axisNames =
        modelo.axis2Name === null ? [modelo.axis1Name] : [modelo.axis1Name, modelo.axis2Name];
      return {
        id: modelo.id,
        code: modelo.code,
        name: modelo.name,
        axisNames,
        variants: modelo.variants.map((variante) => ({
          sku: variante.sku,
          values: [variante.variantValue1, variante.variantValue2]
            .slice(0, axisNames.length)
            .map((value) => value ?? ""),
        })),
      };
    });
  }

  /** La clave cruda si no hay entrada: mejor eso que una celda vacía. */
  private translate(key: string, locale: Locale, args?: Record<string, unknown>): string {
    const translated = this.i18n.translate(key, { lang: locale, ...(args ? { args } : {}) });
    return typeof translated === "string" ? translated : key;
  }

  /**
   * Índice `id ↔ código` por cada campo lookup, en UNA sola query para todos los
   * catálogos destino: resolver registro por registro dentro del bucle de filas
   * convertiría un archivo de 400 productos en 400 queries.
   *
   * Solo registros ACTIVOS, igual que el alta por formulario: un archivado no
   * se puede elegir en la UI y tampoco por planilla.
   */
  /** F4-TAX-11: los grupos de impuesto del negocio, código ↔ id. */
  private taxIndex(user: AuthUser): Promise<TaxGroupIndex> {
    return this.prisma.withTenantContext(user.tenantId, (tx) =>
      loadTaxGroupIndex(tx, user.tenantId),
    );
  }

  private async loadLookupIndexes(
    user: AuthUser,
    fields: readonly FieldDefinition[],
  ): Promise<Map<string, LookupIndex>> {
    const lookupFields = fields.filter(
      (field) => field.fieldType === "lookup" && field.lookupCatalogId,
    );
    if (lookupFields.length === 0) {
      return new Map();
    }

    const catalogIds = [...new Set(lookupFields.map((field) => field.lookupCatalogId as string))];
    const records = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.catalogRecord.findMany({
        where: { catalogId: { in: catalogIds }, isActive: true },
        select: { id: true, catalogId: true, code: true },
      }),
    );

    const byCatalog = new Map<string, LookupIndex>();
    for (const catalogId of catalogIds) {
      byCatalog.set(catalogId, {
        codeById: new Map(),
        idByCode: new Map(),
        idByLowerCode: new Map(),
      });
    }

    for (const record of records) {
      const index = byCatalog.get(record.catalogId);
      if (!index) {
        continue;
      }
      index.codeById.set(record.id, record.code);
      index.idByCode.set(record.code, record.id);

      // `UNIQUE(catalog_id, code)` es sensible a mayúsculas: "kg" y "KG" pueden
      // convivir. Si eso pasa, el índice laxo se marca ambiguo con `null` y ese
      // código exige coincidencia exacta.
      const lower = record.code.toLowerCase();
      index.idByLowerCode.set(lower, index.idByLowerCode.has(lower) ? null : record.id);
    }

    // Dos campos pueden apuntar al MISMO catálogo: comparten índice.
    const byField = new Map<string, LookupIndex>();
    for (const field of lookupFields) {
      const index = byCatalog.get(field.lookupCatalogId as string);
      if (index) {
        byField.set(field.key, index);
      }
    }
    return byField;
  }

  private async loadFields(user: AuthUser): Promise<FieldDefinition[]> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const catalog = await tx.catalog.findFirst({
        where: { tenantId: user.tenantId, systemKey: PRODUCTS_CATALOG_KEY },
        select: { id: true },
      });

      if (!catalog) {
        return [];
      }

      return tx.catalogField.findMany({
        where: { catalogId: catalog.id },
        select: {
          key: true,
          label: true,
          fieldType: true,
          required: true,
          isArchived: true,
          lookupCatalogId: true,
        },
      });
    });
  }
}

/**
 * Código → id. Primero coincidencia exacta; recién si no la hay se prueba sin
 * distinguir mayúsculas, y solo cuando ese código es inequívoco. Escribir `KG`
 * donde el catálogo dice `kg` es un typo, no una intención de crear algo nuevo,
 * y hacer fallar la fila por eso sería hostil sin ganar nada.
 */
function resolveLookupCode(index: LookupIndex, raw: string): string | null {
  return index.idByCode.get(raw) ?? index.idByLowerCode.get(raw.toLowerCase()) ?? null;
}

/**
 * F10-VARIANT-07 — las variantes NUEVAS (las que no actualizan un producto
 * que ya existe), agrupadas por el código de su modelo en el orden del
 * archivo: así nacen, y en ese orden quedan los valores de cada eje.
 */
function variantsByModel(
  importable: readonly ParsedRow[],
): Map<string, { values: string[]; item: ParsedRow }[]> {
  const porModelo = new Map<string, { values: string[]; item: ParsedRow }[]>();
  for (const item of importable) {
    if (item.variant === null || item.existingId !== null) {
      continue;
    }
    const filas = porModelo.get(item.variant.modelCode) ?? [];
    filas.push({ values: item.variant.values, item });
    porModelo.set(item.variant.modelCode, filas);
  }
  return porModelo;
}

/**
 * F10-VARIANT-07 — el alta de una variante con lo que trae su renglón: cada
 * variante es un producto completo, con su precio, su costo y su código de
 * barras. Lo que la celda no trae toma el valor por omisión del alta de un
 * producto, como en un renglón sin modelo.
 */
function variantProduct(item: ParsedRow): CreateProductDto {
  return {
    sku: item.sku,
    name: item.name,
    baseUnit: item.baseUnit,
    stockMin: item.stockMin,
    location: item.location,
    isComposite: item.isComposite ?? false,
    tracksLots: item.tracksLots ?? false,
    attributes: item.attributes,
    taxGroupId: item.taxGroupId,
    ...(item.price !== null ? { price: item.price } : {}),
    ...(item.cost !== null ? { cost: item.cost } : {}),
    ...(item.barcode !== null ? { barcode: item.barcode } : {}),
  };
}

/**
 * F10-PRESCODE — los códigos que una fila va a escribir y que podrían chocar
 * con otro código del negocio: el sku si el producto es nuevo (el de uno
 * existente no se toca) y el código de barras.
 */
function codigosQueSeEscriben(item: {
  existingId: string | null;
  sku: string;
  barcode: string | null;
}): string[] {
  return [...(item.existingId === null ? [item.sku] : []), ...(item.barcode ? [item.barcode] : [])];
}

/**
 * F10-PRESCODE — el primer choque de la fila con otro código del negocio
 * (`catalog-codes.ts`): el sku si el producto es nuevo, o el código de barras
 * si cambia. Lo propio de la fila (su producto y su presentación base) nunca
 * choca consigo.
 *
 * Un código de barras que ya tiene OTRA presentación se marca aquí, en su
 * fila, con el mensaje de siempre: el índice único lo rechazaría al escribir,
 * pero la importación no traduce esa violación y respondía 500 (pasaba desde
 * antes; lo encontró el verificador el 2026-11-24).
 */
function choqueDeCodigo(
  item: { existingId: string | null; sku: string; barcode: string | null },
  base: { id: string; barcode: string | null } | undefined,
  duenos: Duenos,
): { field: string; message: string; args?: Record<string, string> } | null {
  const propio = {
    productId: item.existingId,
    presentationId: item.existingId === null ? null : (base?.id ?? null),
  };
  if (item.existingId === null) {
    const dueno = firstCodeClash(duenos, item.sku, { como: "sku", ...propio });
    if (dueno !== null) {
      return { field: "sku", message: codeTakenMessage(dueno.kind), args: codeTakenArgs(dueno) };
    }
  }
  const codigoDeAntes = item.existingId === null ? null : (base?.barcode ?? null);
  if (item.barcode !== null && item.barcode !== codigoDeAntes) {
    const comoBarras = { como: "barcode" as const, ...propio };
    if (takenInSameColumn(duenos, item.barcode, comoBarras)) {
      return { field: "codigo_de_barras", message: "products.barcode_taken" };
    }
    const dueno = firstCodeClash(duenos, item.barcode, comoBarras);
    if (dueno !== null) {
      return {
        field: "codigo_de_barras",
        message: codeTakenMessage(dueno.kind),
        args: codeTakenArgs(dueno),
      };
    }
  }
  return null;
}
