import { BadRequestException, Injectable, PayloadTooLargeException } from "@nestjs/common";
import {
  documentRejectsPastExpiry,
  type InventoryDocumentType,
  type Locale,
  lotExpiryProblem,
  lotExpiryToday,
  normalizeCode,
  normalizeLotCode,
  unitName,
} from "@sellpoint/shared";
import { spreadsheetFilenameBase } from "../../common/spreadsheet/filenames";
import { canonicalHeader, localizeHeaders } from "../../common/spreadsheet/import-headers";
import {
  columnIndexes,
  parseSpreadsheet,
  SPREADSHEET_MAX_COUNT_ROWS,
  SPREADSHEET_MAX_DATA_ROWS,
  SpreadsheetBusyException,
  type SpreadsheetFormat,
  SpreadsheetLimitError,
  serializeSpreadsheet,
} from "../../common/spreadsheet/spreadsheet";
import { parseSpreadsheetDate } from "../../common/spreadsheet/spreadsheet-date";
import { limitErrorBody } from "../../common/spreadsheet/spreadsheet-limits";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { DocumentsService } from "./documents.service";

/** 5 MB de contenido REAL (en base64 pesa ~33% más — se mide decodificado). */
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/**
 * Las columnas de cada tipo. Se escriben en español porque es COPY: lo lee una
 * persona en Excel, no una máquina (LEY de idioma: lo que lee una persona va
 * en su idioma, los identificadores en inglés).
 */
const COLUMNS: Record<InventoryDocumentType, string[]> = {
  entry: ["sku", "presentacion", "cantidad", "costo_unitario", "lote", "caducidad", "ubicacion"],
  // Una salida no tiene precio de compra.
  exit: ["sku", "presentacion", "cantidad", "lote", "caducidad", "ubicacion"],
  physical_count: ["sku", "lote", "caducidad", "ubicacion", "contado"],
};

/**
 * Las que en el xlsx van como NÚMERO, en el tipo que las tenga. El sku, la
 * presentación, el lote y la caducidad quedan como texto.
 */
const NUMERIC_COLUMNS = ["cantidad", "costo_unitario", "contado"];

/**
 * La fila de ejemplo. Su caducidad es el 31 de diciembre del año que viene y
 * no una fecha fija: la fija (2026-07-01) se quedó en el pasado, y una entrada
 * no recibe mercancía caducada, así que la plantilla subida tal cual rebotaba
 * (Carlos, 2026-11-02).
 */
function example(type: InventoryDocumentType, now = new Date()): string[] {
  const caducidad = `${now.getUTCFullYear() + 1}-12-31`;
  const filas: Record<InventoryDocumentType, string[]> = {
    entry: ["PAR-500", "Caja ×12", "3", "15.50", "st10", caducidad, "A-3"],
    exit: ["PAR-500", "Caja ×12", "1", "st10", caducidad, "A-3"],
    physical_count: ["PAR-500", "st10", caducidad, "A-3", "9"],
  };
  return filas[type];
}

export interface ImportedRow {
  row: number;
  productId: string | null;
  sku: string;
  presentationId: string | null;
  quantity: number | null;
  unitCost: number | null;
  lotCode: string | null;
  expiresAt: string | null;
  location: string | null;
  counted: number | null;
  error: string | null;
  /** Lo que el mensaje de `error` interpola, cuando lo necesita (F10-BULK-09). */
  errorArgs?: Record<string, string>;
}

/**
 * F3-DOC-05 — cargar las líneas de un borrador desde una planilla.
 *
 * ── La decisión que define esta clase ───────────────────────────────────
 *
 * **Las filas con error igual entran como líneas**, con su problema anotado.
 * El import de productos de F2 hace lo contrario (rechaza el archivo o pide
 * `skipErrors`), y acá no sirve: el destino es un BORRADOR, que existe
 * justamente para corregirse en pantalla. Devolverle a alguien un archivo de
 * 200 filas porque tres tienen el sku mal escrito lo obliga a editar en Excel
 * y volver a subir, cuando podría arreglarlo en la fila que ya está viendo.
 */
@Injectable()
export class DocumentImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
  ) {}

  /** La plantilla vacía con una fila de ejemplo, para que se entienda el formato. */
  async template(
    type: InventoryDocumentType,
    format: SpreadsheetFormat,
    locale: Locale = "es",
  ): Promise<{ body: Buffer; contentType: string; filename: string }> {
    const file = await serializeSpreadsheet(
      [localizeHeaders(COLUMNS[type], locale), example(type)],
      format,
      {
        numericColumns: columnIndexes(COLUMNS[type], NUMERIC_COLUMNS),
      },
    );
    return {
      ...file,
      filename: `${spreadsheetFilenameBase("plantilla", locale)}-${type}.${format}`,
    };
  }

  async importLines(
    user: AuthUser,
    documentId: string,
    input: { file: string; format: SpreadsheetFormat; mode: "replace" | "append" },
    scope?: UserScope,
  ): Promise<{ imported: number; withErrors: number; rows: ImportedRow[] }> {
    // Se mide el contenido REAL: en base64 un archivo pesa ~33% más y el
    // límite terminaría siendo otro del que dice ser.
    const bytes =
      input.format === "xlsx"
        ? Buffer.from(input.file, "base64").byteLength
        : Buffer.byteLength(input.file, "utf8");
    if (bytes > MAX_IMPORT_BYTES) {
      throw new PayloadTooLargeException({ message: "inventory.count_file_too_large" });
    }

    // F10-SEC2-28: un conteo acepta hasta 25,000 renglones (su plantilla sale
    // con un renglón por producto y lote); una entrada o una salida, 10,000.
    // Se pregunta solo el tipo, ANTES de leer el archivo y fuera de la
    // transacción: leerlo adentro la dejaría abierta mientras espera su turno.
    // Si el documento no existe, `assertDraft` lo dice más abajo.
    const tipo = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.inventoryDocument.findFirst({
        where: { id: documentId, tenantId: user.tenantId },
        select: { type: true },
      }),
    );
    const maxDataRows =
      tipo?.type === "physical_count" ? SPREADSHEET_MAX_COUNT_ROWS : SPREADSHEET_MAX_DATA_ROWS;

    let rows: string[][];
    try {
      rows = await parseSpreadsheet(input.file, input.format, { maxDataRows });
    } catch (error) {
      if (error instanceof SpreadsheetBusyException) {
        throw error;
      }
      if (error instanceof SpreadsheetLimitError) {
        throw new BadRequestException(limitErrorBody(error));
      }
      throw new BadRequestException({ message: "inventory.import_unreadable" });
    }
    if (rows.length < 2) {
      throw new BadRequestException({ message: "inventory.import_empty" });
    }

    const header = (rows[0] ?? []).map((c) => canonicalHeader(c).toLowerCase());
    const idx = (name: string) => header.indexOf(name);
    const body = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ""));

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      // La caducidad llega como texto (formato Texto en el Excel): «05/08» es
      // 5 de agosto en México y 8 de mayo en Estados Unidos.
      const { country, timezone } = await tx.tenant.findUniqueOrThrow({
        where: { id: user.tenantId },
        select: { country: true, timezone: true },
      });
      const diaPrimero = country !== "US";
      // Lo caducado solo pesa en una entrada de mercancía; el año, siempre.
      // «Hoy» es el día del negocio, no el de UTC.
      const rechazarAntesDe = documentRejectsPastExpiry(document) ? lotExpiryToday(timezone) : null;

      // F9-SUPPCAT-01: los sku viven en MAYÚSCULAS; una planilla con `abc` tiene que encontrar a `ABC`.
      const skus = [
        ...new Set(body.map((r) => normalizeCode(r[idx("sku")] ?? "")).filter(Boolean)),
      ];
      const productos = await tx.product.findMany({
        where: { tenantId: user.tenantId, sku: { in: skus } },
        select: { id: true, sku: true, tracksLots: true, baseUnit: true },
      });
      const porSku = new Map(productos.map((p) => [p.sku.toLowerCase(), p.id]));
      const conControlDeLote = new Set(productos.filter((p) => p.tracksLots).map((p) => p.id));
      const unidadBase = new Map(productos.map((p) => [p.id, p.baseUnit]));

      const presentaciones = await tx.productPresentation.findMany({
        where: { tenantId: user.tenantId, productId: { in: [...porSku.values()] } },
        select: { id: true, productId: true, name: true, factor: true },
      });
      const esConteo = document.type === "physical_count";

      const num = (raw: string | undefined): number | null => {
        const value = (raw ?? "").trim().replace(",", ".");
        if (value === "") {
          return null;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const texto = (raw: string | undefined): string | null => {
        const value = (raw ?? "").trim();
        return value === "" ? null : value;
      };
      // «contado» (Carlos, 2026-09-01): una celda con texto («diez») o un
      // negativo no es un conteo. Se reporta en la fila para que se vea de
      // dónde vino, y la previa la vuelve a marcar hasta que se corrija.
      const contadoInvalido = (raw: string | undefined): string | null => {
        const value = (raw ?? "").trim();
        if (value === "") {
          return null;
        }
        const parsed = num(value);
        if (parsed === null) {
          return "inventory.count_invalid";
        }
        return parsed < 0 ? "inventory.count_negative" : null;
      };

      const parsed: ImportedRow[] = body.map((raw, index) => {
        // +2: la fila 1 es el encabezado y Excel cuenta desde 1 — el número
        // que se reporta tiene que ser el que la persona ve en su pantalla.
        const row = index + 2;
        const sku = normalizeCode(raw[idx("sku")] ?? "");
        const productId = porSku.get(sku.toLowerCase()) ?? null;
        const nombrePresentacion = texto(raw[idx("presentacion")]);
        const lote = texto(raw[idx("lote")]);
        const presentacion =
          productId === null || nombrePresentacion === null
            ? undefined
            : presentaciones.find(
                (p) =>
                  p.productId === productId &&
                  p.name.toLowerCase() === nombrePresentacion.toLowerCase(),
              );
        // F10-BULK-09: un conteo va en unidad base y su factor nunca se aplica
        // («3» con «Bolsa 10 Kg» se contaba como 3 kilogramos). La fila se
        // marca y entra SIN presentación ni contado: la previa pide el contado
        // en la unidad base, en vez de confirmar un número equivocado.
        const empaqueEnConteo =
          esConteo && presentacion !== undefined && !presentacion.factor.equals(1);
        const presentationId = empaqueEnConteo ? null : (presentacion?.id ?? null);

        // Una fecha que no se entiende se marca en la fila y la línea se guarda
        // sin caducidad: la previa pide corregirla antes de confirmar. Lo
        // mismo una fecha que se entiende pero no sirve (Carlos, 2026-11-02):
        // un año fuera de 2000–2099, o una ya pasada en una entrada.
        const caducidad = parseSpreadsheetDate(raw[idx("caducidad")] ?? "", diaPrimero);
        const costo = num(raw[idx("costo_unitario")]);
        const costoNegativo = costo !== null && costo < 0;
        const problemaCaducidad =
          caducidad.date === null
            ? null
            : lotExpiryProblem(caducidad.date, { rejectBefore: rechazarAntesDe });
        return {
          row,
          productId,
          sku,
          presentationId,
          quantity: num(raw[idx("cantidad")]),
          // F10-SEC2-22: un costo negativo se marca en la fila y la línea se
          // guarda SIN costo, como la caducidad que no sirve: la previa lo
          // pide antes de confirmar, en vez de bajar el costo promedio.
          unitCost: costoNegativo ? null : costo,
          // NORMALIZADO, igual que en `lotCodeField()` de los DTOs: esta era
          // la única puerta al API que leía la celda tal cual, y como
          // `product_lots` tiene `@@unique([productId, lotCode])`, «st9» y
          // «ST9» entraban como DOS lotes del mismo producto — existencias
          // partidas y FEFO tratándolos por separado (Carlos, 2026-09-01).
          lotCode: lote === null ? null : normalizeLotCode(lote) || null,
          expiresAt: problemaCaducidad === null ? caducidad.date : null,
          location: texto(raw[idx("ubicacion")]),
          counted: empaqueEnConteo ? null : num(raw[idx("contado")]),
          error:
            productId === null
              ? "inventory.product_not_found"
              : nombrePresentacion !== null && presentacion === undefined
                ? "inventory.presentation_invalid"
                : empaqueEnConteo
                  ? "inventory.count_presentation_not_base"
                  : caducidad.invalid
                    ? "inventory.expiry_invalid"
                    : problemaCaducidad === "year_out_of_range"
                      ? "inventory.expiry_year_out_of_range"
                      : problemaCaducidad === "in_past"
                        ? "inventory.expiry_in_past"
                        : costoNegativo
                          ? "inventory.unit_cost_negative"
                          : contadoInvalido(raw[idx("contado")]),
          ...(empaqueEnConteo && productId !== null
            ? {
                errorArgs: {
                  unit: unitName(unidadBase.get(productId) ?? "unit", user.locale, {
                    plural: true,
                  }).toLowerCase(),
                },
              }
            : {}),
        };
      });

      if (input.mode === "replace") {
        await tx.inventoryDocumentLine.deleteMany({ where: { documentId } });
      }
      const desde = await tx.inventoryDocumentLine.aggregate({
        where: { documentId },
        _max: { lineNo: true },
      });

      // Solo las filas que resolvieron producto se pueden guardar: una línea
      // sin `product_id` no cabe en la tabla. Las demás vuelven en la respuesta
      // marcadas, para que la pantalla las muestre y el usuario las corrija.
      const guardables = parsed.filter((r) => r.productId !== null);

      // En un CONTEO, `quantity` guarda el teórico que había CUANDO se capturó
      // la fila. No es la cantidad de un movimiento —un conteo no mueve lo
      // capturado sino la diferencia—: es la foto contra la que se compara al
      // aprobar. Sin ella no habría forma de saber que alguien movió el saldo
      // entre contar y aprobar, que es justo lo que el `drifted` reporta.
      const teoricoAlCapturar = new Map<number, string>();
      if (document.type === "physical_count" && guardables.length > 0) {
        const productIds = [...new Set(guardables.map((r) => r.productId as string))];
        const [saldos, lotes] = await Promise.all([
          tx.stockByWarehouse.findMany({
            where: { warehouseId: document.warehouseId, productId: { in: productIds } },
            select: { productId: true, quantity: true },
          }),
          tx.stockLot.findMany({
            where: { warehouseId: document.warehouseId, lot: { productId: { in: productIds } } },
            select: {
              location: true,
              quantity: true,
              lot: { select: { productId: true, lotCode: true } },
            },
          }),
        ]);
        const porProducto = new Map(saldos.map((r) => [r.productId, r.quantity.toString()]));
        const porLote = new Map(
          lotes.map((l) => [
            `${l.lot.productId}|${l.lot.lotCode}|${l.location}`,
            l.quantity.toString(),
          ]),
        );
        const enLotes = new Map<string, Prisma.Decimal>();
        for (const l of lotes) {
          enLotes.set(
            l.lot.productId,
            (enLotes.get(l.lot.productId) ?? new Prisma.Decimal(0)).plus(l.quantity),
          );
        }
        for (const r of guardables) {
          const productId = r.productId as string;
          const clave = `${productId}|${r.lotCode ?? ""}|${r.location ?? ""}`;
          // La fila SIN lote de un producto que SÍ se controla por lote vale lo
          // que no tiene lote (el total menos sus lotes), igual que en la
          // plantilla. Con el total, el Queso Oaxaca de Carlos (2026-11-01)
          // salía con 448.8 de teórico en la fila de sus 33 kg sin lote.
          const sinLote = conControlDeLote.has(productId)
            ? new Prisma.Decimal(porProducto.get(productId) ?? "0")
                .minus(enLotes.get(productId) ?? new Prisma.Decimal(0))
                .toString()
            : (porProducto.get(productId) ?? "0");
          teoricoAlCapturar.set(r.row, r.lotCode === null ? sinLote : (porLote.get(clave) ?? "0"));
        }
      }
      let lineNo = desde._max.lineNo ?? 0;
      await tx.inventoryDocumentLine.createMany({
        data: guardables.map((r) => ({
          tenantId: user.tenantId,
          documentId,
          lineNo: ++lineNo,
          productId: r.productId as string,
          presentationId: r.presentationId,
          quantity:
            document.type === "physical_count" ? (teoricoAlCapturar.get(r.row) ?? "0") : r.quantity,
          unitCost: r.unitCost,
          lotCode: r.lotCode,
          expiresAt: r.expiresAt ? new Date(r.expiresAt) : null,
          location: r.location,
          counted: r.counted,
        })),
      });

      return {
        imported: guardables.length,
        withErrors: parsed.filter((r) => r.error !== null).length,
        rows: parsed,
      };
    });
  }
}
