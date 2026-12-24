import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { documentRejectsPastExpiry } from "@sellpoint/shared";
import { hoyDeCaducidad } from "../../common/business-today";
import {
  type InventoryDocument,
  type InventoryDocumentLine,
  Prisma,
} from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { resolveCountBreakdown } from "./count-breakdown";
import { DocumentsService } from "./documents.service";
import type { ReplaceDocumentLinesDto, UpsertDocumentLineDto } from "./dto/document.dto";
import { BASE_CAPTURE, loadExitLots, nextLot, nextLotForExcess, splitExcess } from "./exit-lots";
import { assertLotExpiry } from "./lot-expiry";

/**
 * F3-DOC-04 — las líneas del borrador.
 *
 * Todo lo de acá es **autoguardado**: cada vez que alguien agrega un producto o
 * corrige una cantidad, se escribe. Por eso guarda **sin validar de fondo** —
 * una línea a medio llenar es un estado legítimo mientras el documento sea
 * borrador, y rechazarla haría perder el trabajo que el borrador vino a
 * proteger. Lo que valida duro es el `confirm`; lo que avisa antes es la previa.
 *
 * Con UNA excepción, la caducidad tecleada (Carlos, 2026-11-02): un año fuera
 * de 2000–2099 no es una línea a medio llenar sino un dato mal escrito, y una
 * fecha ya pasada en una entrada de mercancía no se va a poder confirmar
 * nunca. Las dos se rechazan al guardar, cuando quien la tecleó todavía tiene
 * el campo enfrente.
 *
 * Y el DESGLOSE del conteo (F10-BULK-11) también se valida al guardar: es de
 * donde sale el contado, y un contado calculado de una presentación ajena no
 * es una línea a medio llenar.
 */
@Injectable()
export class DocumentLinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
  ) {}

  /**
   * Agrega una línea. Si el producto ya está en el borrador **con la misma
   * presentación y el mismo lote**, SUMA en vez de duplicar: es lo que espera
   * quien escanea dos veces el mismo código. Con otra presentación son líneas
   * distintas, porque "2 cajas" y "3 unidades" no se suman sin convertir.
   *
   * En una SALIDA, un producto con lotes entra con el lote que le toca (ver
   * `lineToAddTo`): agregarlo otra vez abre otro renglón con el siguiente.
   */
  async add(
    user: AuthUser,
    documentId: string,
    dto: UpsertDocumentLineDto,
    scope?: UserScope,
  ): Promise<InventoryDocumentLine> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      assertCaducidadTecleada(document, dto.expiresAt, await hoyDeCaducidad(tx, user.tenantId));
      await assertProductosDelNegocio(tx, user.tenantId, [dto]);

      // Sin presentación EXPLÍCITA (undefined, no null), la línea nace con la
      // de factor 1 del producto: matemáticamente neutra (cantidad × 1), pero
      // bien nombrada y con `allowFractionalInput` aplicando — el camino null
      // esquivaba la regla de enteros y duplicaba la opción en el selector.
      // `null` explícito sigue siendo la unidad base: el default es solo para
      // lo que el cliente no dijo.
      let presentationId = dto.presentationId ?? null;
      if (dto.presentationId === undefined) {
        const base = await tx.productPresentation.findFirst({
          where: { productId: dto.productId, factor: 1, isActive: true },
          orderBy: { isDefaultSale: "desc" },
          select: { id: true },
        });
        presentationId = base?.id ?? null;
      }

      const { lotCode, existente } = await this.lineToAddTo(tx, document, dto, presentationId);

      // F10-BULK-11: el desglose se valida y se aplica ANTES de decidir si se
      // suma o se crea. La rama que suma lo descartaba con 201 (lo encontró el
      // verificador): un desglose en una entrada daba 422 en un renglón nuevo
      // y pasaba en silencio sobre uno que ya existía.
      const desglose = await this.breakdownData(tx, user, document, dto.productId, dto);

      if (existente !== null) {
        const suma =
          dto.quantity === undefined || dto.quantity === null
            ? existente.quantity
            : new Prisma.Decimal((existente.quantity ?? 0).toString()).plus(dto.quantity);
        return tx.inventoryDocumentLine.update({
          where: { id: existente.id },
          data: { quantity: suma, ...desglose },
        });
      }

      // El `lineNo` es lo que el usuario ve en el papel, así que arranca en 1 y
      // no se reusa: quitar la línea 2 deja 1 y 3, y eso es correcto.
      const ultimo = await tx.inventoryDocumentLine.aggregate({
        where: { documentId },
        _max: { lineNo: true },
      });

      return tx.inventoryDocumentLine.create({
        data: {
          tenantId: user.tenantId,
          documentId,
          lineNo: (ultimo._max.lineNo ?? 0) + 1,
          productId: dto.productId,
          presentationId,
          quantity: dto.quantity ?? null,
          unitCost: dto.unitCost ?? null,
          lotCode,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
          location: dto.location ?? null,
          counted: dto.counted ?? null,
          ...desglose,
        },
      });
    });
  }

  /**
   * El renglón al que se suma lo agregado, o el lote del renglón nuevo.
   *
   * «Un renglón, un lote» (Carlos, 2026-12-23): en una salida, un producto con
   * lotes que llega SIN decir cuál (`undefined`, no `null`) toma el que vence
   * primero de los que no tienen ya su renglón. El lote queda elegido de
   * verdad: si el renglón solo lo «recomendara», agregar el producto otra vez
   * caería en el mismo renglón sin que nada lo dijera.
   *
   * Un renglón que todavía no tiene cantidad se devuelve tal cual: no le falta
   * otro lote, le falta que escriban cuánto.
   */
  private async lineToAddTo(
    tx: Prisma.TransactionClient,
    document: InventoryDocument,
    dto: UpsertDocumentLineDto,
    presentationId: string | null,
  ): Promise<{ lotCode: string | null; existente: InventoryDocumentLine | null }> {
    const product =
      document.type === "exit" && dto.lotCode === undefined
        ? await tx.product.findFirst({
            where: { id: dto.productId, tenantId: document.tenantId, tracksLots: true },
            select: { sku: true },
          })
        : null;
    if (product === null) {
      const lotCode = dto.lotCode ?? null;
      const existente = await tx.inventoryDocumentLine.findFirst({
        where: { documentId: document.id, productId: dto.productId, presentationId, lotCode },
      });
      return { lotCode, existente };
    }

    const { lines, left } = await loadExitLots(tx, document, dto.productId);
    const same = lines.filter(({ line }) => line.presentationId === presentationId);
    const empty = same.find(({ line }) => line.quantity === null || line.quantity.isZero());
    if (empty !== undefined) {
      return {
        lotCode: empty.line.lotCode,
        existente: await tx.inventoryDocumentLine.findUniqueOrThrow({
          where: { id: empty.line.id },
        }),
      };
    }

    const presentation =
      presentationId === null
        ? null
        : await tx.productPresentation.findUniqueOrThrow({
            where: { id: presentationId },
            select: { name: true, factor: true, allowFractionalInput: true },
          });
    const used = new Set(same.flatMap(({ source }) => (source === undefined ? [] : [source])));
    const lot = nextLot(left, presentation ?? BASE_CAPTURE, used);
    if (lot === undefined && lines.length > 0) {
      // Les quedan piezas sueltas: decir que todos ya tienen renglón sería falso.
      if (presentation !== null && nextLot(left, BASE_CAPTURE, used) !== undefined) {
        throw new ConflictException({
          message: "inventory.no_lot_fits_package",
          args: { ...product, presentation: presentation.name },
        });
      }
      throw new ConflictException({ message: "inventory.lots_already_on_lines", args: product });
    }
    // El primer renglón entra aunque no haya de dónde: su aviso dice cuánto hay.
    return { lotCode: lot?.lotCode ?? null, existente: null };
  }

  /**
   * Lo que no cabe en el lote de un renglón pasa al siguiente lote: el renglón
   * se queda con lo que su lote tiene y el resto va en otro (Carlos,
   * 2026-12-23). Si no cabe ni un empaque completo, el renglón cambia de lote.
   *
   * Sin nada que pasar no hace nada: un doble clic no debe mover dos veces.
   */
  async moveExcessToNextLot(
    user: AuthUser,
    documentId: string,
    lineId: string,
    scope?: UserScope,
  ): Promise<InventoryDocumentLine> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      const linea = await tx.inventoryDocumentLine.findFirst({
        where: { id: lineId, documentId },
        include: { product: { select: { sku: true, tracksLots: true } } },
      });
      if (linea === null) {
        throw new NotFoundException({ message: "inventory.document_line_not_found" });
      }
      const { product, ...line } = linea;
      if (document.type !== "exit" || !product.tracksLots || line.quantity === null) {
        return line;
      }

      const { lines, left } = await loadExitLots(tx, document, line.productId);
      const own = lines.find((other) => other.line.id === lineId);
      if (own?.source === undefined || own.shortfall.isZero()) {
        return line;
      }
      const capture = own.line.presentation ?? BASE_CAPTURE;
      const next = nextLotForExcess(left, capture, own.source, document.reasonCode);
      if (next === undefined) {
        throw new ConflictException({
          message: "inventory.no_more_lots",
          args: { sku: product.sku },
        });
      }

      const { keep, move } = splitExcess(line.quantity, own.shortfall, capture);
      // La ubicación y la caducidad eran del lote anterior.
      const inNextLot = { lotCode: next.lotCode, location: null, expiresAt: null };
      const target = lines.find(
        (other) =>
          other.line.id !== lineId &&
          other.line.presentationId === line.presentationId &&
          other.source === next.lotCode,
      );
      if (keep.isZero() && target === undefined) {
        return tx.inventoryDocumentLine.update({ where: { id: lineId }, data: inNextLot });
      }
      if (keep.isZero()) {
        await tx.inventoryDocumentLine.delete({ where: { id: lineId } });
      } else {
        await tx.inventoryDocumentLine.update({
          where: { id: lineId },
          data: { quantity: keep, lotCode: own.source },
        });
      }
      if (target !== undefined) {
        return tx.inventoryDocumentLine.update({
          where: { id: target.line.id },
          data: { quantity: move.plus(target.line.quantity ?? 0) },
        });
      }
      const ultimo = await tx.inventoryDocumentLine.aggregate({
        where: { documentId },
        _max: { lineNo: true },
      });
      return tx.inventoryDocumentLine.create({
        data: {
          tenantId: user.tenantId,
          documentId,
          lineNo: (ultimo._max.lineNo ?? 0) + 1,
          productId: line.productId,
          presentationId: line.presentationId,
          quantity: move,
          ...inNextLot,
        },
      });
    });
  }

  async update(
    user: AuthUser,
    documentId: string,
    lineId: string,
    dto: Partial<UpsertDocumentLineDto>,
    scope?: UserScope,
  ): Promise<InventoryDocumentLine> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      assertCaducidadTecleada(document, dto.expiresAt, await hoyDeCaducidad(tx, user.tenantId));

      const linea = await tx.inventoryDocumentLine.findFirst({ where: { id: lineId, documentId } });
      if (linea === null) {
        throw new NotFoundException({ message: "inventory.document_line_not_found" });
      }
      if (dto.presentationId) {
        await assertProductosDelNegocio(tx, user.tenantId, [
          { productId: linea.productId, presentationId: dto.presentationId },
        ]);
      }

      return tx.inventoryDocumentLine.update({
        where: { id: lineId },
        data: {
          ...(dto.presentationId !== undefined && { presentationId: dto.presentationId ?? null }),
          ...(dto.quantity !== undefined && { quantity: dto.quantity ?? null }),
          // F9-COSTMODE-06: el neto que trajo el puente corresponde al costo
          // que se ve; si el costo cambia, el neto se rederiva al confirmar.
          ...(dto.unitCost !== undefined && { unitCost: dto.unitCost ?? null, unitCostNet: null }),
          ...(dto.lotCode !== undefined && { lotCode: dto.lotCode ?? null }),
          ...(dto.expiresAt !== undefined && {
            expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
          }),
          ...(dto.location !== undefined && { location: dto.location ?? null }),
          ...(dto.counted !== undefined && { counted: dto.counted ?? null }),
          // Al final: si hay desglose, su contado pisa el del cuerpo.
          ...(await this.breakdownData(tx, user, document, linea.productId, dto)),
        },
      });
    });
  }

  private async breakdownData(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    document: InventoryDocument,
    productId: string,
    dto: Pick<Partial<UpsertDocumentLineDto>, "counted" | "countBreakdown">,
  ): Promise<BreakdownData> {
    if (dto.countBreakdown !== undefined && dto.countBreakdown !== null) {
      const { countBreakdown, counted } = await resolveCountBreakdown(
        tx,
        user.tenantId,
        document,
        productId,
        dto.countBreakdown,
      );
      return { countBreakdown, counted };
    }
    if (dto.countBreakdown === null || dto.counted !== undefined) {
      return { countBreakdown: Prisma.DbNull };
    }
    return {};
  }

  async remove(
    user: AuthUser,
    documentId: string,
    lineId: string,
    scope?: UserScope,
  ): Promise<void> {
    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      await tx.inventoryDocumentLine.deleteMany({ where: { id: lineId, documentId } });
    });
  }

  /**
   * Reemplazo masivo: lo que usa el pegado desde una planilla y la importación
   * en modo `replace`. Borra y reescribe en la MISMA transacción para que
   * nadie vea el borrador vacío en el medio.
   */
  async replace(
    user: AuthUser,
    documentId: string,
    dto: ReplaceDocumentLinesDto,
    scope?: UserScope,
  ): Promise<InventoryDocumentLine[]> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.documents.assertDraft(tx, user.tenantId, documentId, scope);
      // Antes de borrar: un rechazo deja el borrador como estaba.
      const hoy = await hoyDeCaducidad(tx, user.tenantId);
      dto.lines.forEach((line, index) => {
        assertCaducidadTecleada(document, line.expiresAt, hoy, { lineIndex: index });
      });
      await assertProductosDelNegocio(tx, user.tenantId, dto.lines, { conIndice: true });
      // Se validan TODOS antes de borrar: un desglose malo deja el borrador como estaba.
      const desgloses: BreakdownData[] = [];
      for (const line of dto.lines) {
        desgloses.push(await this.breakdownData(tx, user, document, line.productId, line));
      }
      await tx.inventoryDocumentLine.deleteMany({ where: { documentId } });

      if (dto.lines.length === 0) {
        return [];
      }

      await tx.inventoryDocumentLine.createMany({
        data: dto.lines.map((line, index) => ({
          tenantId: user.tenantId,
          documentId,
          lineNo: index + 1,
          productId: line.productId,
          presentationId: line.presentationId ?? null,
          quantity: line.quantity ?? null,
          unitCost: line.unitCost ?? null,
          lotCode: line.lotCode ?? null,
          expiresAt: line.expiresAt ? new Date(line.expiresAt) : null,
          location: line.location ?? null,
          counted: line.counted ?? null,
          ...desgloses[index],
        })),
      });

      return tx.inventoryDocumentLine.findMany({
        where: { documentId },
        orderBy: { lineNo: "asc" },
      });
    });
  }
}

/**
 * Lo que el desglose escribe en la línea (F10-BULK-11):
 *
 * - con desglose, el desglose y el contado que sale de él;
 * - con `countBreakdown: null`, o con un `counted` tecleado sin desglose, lo
 *   borra: un contado escrito a mano ya no es la suma de esos empaques;
 * - sin ninguno de los dos, nada.
 */
type BreakdownData =
  | { countBreakdown: Prisma.InputJsonValue; counted: Prisma.Decimal }
  | { countBreakdown: typeof Prisma.DbNull }
  | Record<string, never>;

/**
 * La caducidad que viene en el cuerpo: el año siempre, y lo ya caducado solo
 * en una entrada de mercancía (`documentRejectsPastExpiry`). Una salida o un
 * conteo pueden nombrar un lote que ya caducó: es justo lo que se saca o se
 * cuenta.
 */
function assertCaducidadTecleada(
  document: InventoryDocument,
  expiresAt: string | null | undefined,
  hoy: Date,
  args: Record<string, unknown> = {},
): void {
  if (!expiresAt) {
    return;
  }
  assertLotExpiry(expiresAt, {
    rejectBefore: documentRejectsPastExpiry(document) ? hoy : null,
    namespace: "inventory",
    args: { ...args, field: "expiresAt" },
  });
}

/**
 * F10-SEC2-23 — el producto y la presentación de cada línea tienen que ser de
 * este negocio. El autoguardado no valida de fondo (ver arriba), pero un id de
 * otro negocio no es una línea a medio llenar: dejaría en el borrador un
 * producto ajeno, con su nombre en la previa y en el PDF.
 *
 * Una presentación tiene que ser del producto de SU línea, no solo del negocio.
 * Que esté activa lo sigue revisando el `confirm`: en un borrador se vale.
 */
async function assertProductosDelNegocio(
  tx: Prisma.TransactionClient,
  tenantId: string,
  lines: ReadonlyArray<{ productId: string; presentationId?: string | null }>,
  { conIndice = false }: { conIndice?: boolean } = {},
): Promise<void> {
  if (lines.length === 0) {
    return;
  }
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const propios = await tx.product.findMany({
    where: { id: { in: productIds }, tenantId },
    select: { id: true },
  });
  const idsPropios = new Set(propios.map((product) => product.id));

  const presentationIds = [
    ...new Set(lines.flatMap((line) => (line.presentationId ? [line.presentationId] : []))),
  ];
  const presentaciones =
    presentationIds.length === 0
      ? []
      : await tx.productPresentation.findMany({
          where: { id: { in: presentationIds }, tenantId },
          select: { id: true, productId: true },
        });
  const productoDe = new Map(presentaciones.map((p) => [p.id, p.productId]));

  lines.forEach((line, lineIndex) => {
    const donde = conIndice ? { lineIndex } : {};
    if (!idsPropios.has(line.productId)) {
      throw new NotFoundException({
        message: "inventory.product_not_found",
        args: { ...donde, field: "productId" },
      });
    }
    if (line.presentationId && productoDe.get(line.presentationId) !== line.productId) {
      throw new UnprocessableEntityException({
        message: "inventory.presentation_invalid",
        args: { ...donde, field: "presentationId" },
      });
    }
  });
}
