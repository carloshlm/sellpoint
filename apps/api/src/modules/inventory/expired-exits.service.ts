import { ConflictException, Injectable } from "@nestjs/common";
import { type Locale, localeToBcp47 } from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { hoyDeCaducidad } from "../../common/business-today";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import type { ExpiredExitsDto } from "./dto/lots-query.dto";
import { findExitDrafts } from "./exit-drafts";
import { nextFolio } from "./folio";
import { assertActiveWarehouse, assertWarehouseInScope } from "./warehouse-scope.helpers";

const placeKey = (place: { lotId: string; location: string }) =>
  JSON.stringify([place.lotId, place.location]);

/**
 * F10-EXPIRED (Carlos, 2026-12-25) — dar salida a varios lotes caducados de
 * una vez. Antes era una salida por renglón: una docena de lotes, una docena
 * de documentos por confirmar.
 *
 * Crea UN borrador, de UNA sucursal. Se queda sin confirmar a propósito: antes
 * de dar de baja la mercancía se coteja con lo que hay en el estante. Por eso
 * mismo no reparte lo elegido en varias salidas: nadie coteja tres estantes a
 * la vez, y alguna se quedaría abierta.
 */
@Injectable()
export class ExpiredExitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly i18n: I18nService,
  ) {}

  /**
   * TODO O NADA: si algo de lo elegido ya no está vencido, ya no tiene piezas
   * o ya entró en otra salida, no se crea la salida y la pantalla vuelve a leer
   * la lista. Crear «las que se pudieron» dejaría a la persona adivinando
   * cuáles faltaron.
   */
  async create(
    user: AuthUser,
    scope: UserScope,
    { warehouseId, lots }: ExpiredExitsDto,
    locale: Locale,
  ): Promise<{ id: string; folio: string }> {
    const { tenantId } = user;
    const wanted = new Set(lots.map(placeKey));
    assertWarehouseInScope(scope, warehouseId);

    return this.prisma.withTenantContext(tenantId, async (tx) => {
      // Dos clics a la vez leerían los dos «no está en ninguna salida». El
      // candado de asesoría los forma: el segundo lee cuando el primero ya
      // hizo commit, y ve su borrador. Es el patrón de «un solo conteo
      // abierto» (`DocumentsService.createDraft`).
      const lockKey = `expired-exits:${tenantId}`;
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      await assertActiveWarehouse(tx, tenantId, warehouseId);

      const today = await hoyDeCaducidad(tx, tenantId);
      const stock = await tx.stockLot.findMany({
        where: {
          tenantId,
          quantity: { gt: 0 },
          warehouseId,
          lotId: { in: [...new Set(lots.map((place) => place.lotId))] },
          // `lt` y no `lte`: lo que caduca HOY todavía se puede vender.
          lot: { expiresAt: { lt: today } },
        },
        select: {
          lotId: true,
          warehouseId: true,
          location: true,
          quantity: true,
          lot: { select: { lotCode: true, productId: true } },
        },
        // La ubicación vacía al FINAL de su lote: esa línea toma piezas de
        // cualquier ubicación, y si fuera antes se las quitaría a la que sí
        // dice de dónde.
        orderBy: [
          { lot: { expiresAt: "asc" } },
          { lot: { product: { name: "asc" } } },
          { lot: { lotCode: "asc" } },
          { lotId: "asc" },
          { location: "desc" },
        ],
      });
      const chosen = stock
        .filter((row) => wanted.has(placeKey(row)))
        .map((row) => ({ ...row, productId: row.lot.productId, lotCode: row.lot.lotCode }));
      const draftOf = await findExitDrafts(tx, tenantId, chosen);
      if (chosen.length !== wanted.size || chosen.some((row) => draftOf(row) !== null)) {
        throw new ConflictException({ message: "inventory.expired_selection_changed" });
      }

      // La presentación con la que nace cualquier renglón agregado a mano: la
      // de factor 1 (`DocumentLinesService.add`).
      const presentations = await tx.productPresentation.findMany({
        where: {
          tenantId,
          productId: { in: [...new Set(chosen.map((row) => row.productId))] },
          factor: 1,
          isActive: true,
        },
        orderBy: { isDefaultSale: "desc" },
        select: { id: true, productId: true },
      });
      const presentationOf = (productId: string) =>
        presentations.find((presentation) => presentation.productId === productId)?.id ?? null;

      // El motivo «Caducado» exige una nota: se escribe sola, y en el borrador
      // se puede cambiar.
      const reasonNote = String(
        this.i18n.translate("inventory.expired_exit_note", {
          lang: locale,
          args: {
            date: new Intl.DateTimeFormat(localeToBcp47(locale), {
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
              timeZone: "UTC",
            }).format(today),
          },
        }),
      );

      const exit = await tx.inventoryDocument.create({
        data: {
          tenantId,
          folio: await nextFolio(tx, tenantId, "exit"),
          type: "exit",
          warehouseId,
          reasonCode: "expired",
          reasonNote,
          createdBy: user.userId,
        },
        select: { id: true, folio: true },
      });
      await tx.inventoryDocumentLine.createMany({
        data: chosen.map((row, index) => ({
          tenantId,
          documentId: exit.id,
          lineNo: index + 1,
          productId: row.productId,
          presentationId: presentationOf(row.productId),
          quantity: row.quantity,
          lotCode: row.lotCode,
          location: row.location || null,
        })),
      });
      return exit;
    });
  }
}
