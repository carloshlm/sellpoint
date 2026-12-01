import { Injectable, NotFoundException } from "@nestjs/common";
import type { Locale } from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import type { TicketAnnotation, TicketWidth } from "../pos/ticket.renderer";
import { TicketService } from "../pos/ticket.service";
import { enElAlcance } from "./scope";
import { joinedTablesValue, TABLE_LABEL_KEY, tableAnnotationValue } from "./table-label";

/**
 * F9-RESTO-17 — el papel de la cuenta, antes de pagar.
 *
 * Medido en F9-RESTO-01(a): no hay un renderer de la cotización aparte del
 * de la venta, así que la cuenta NO lleva renderer propio (duplicaría el
 * ticket entero). Se imprime la cotización de la cuenta a pagar con el papel
 * de la caja, cambiando lo que la hace cuenta: la marca dice «Cuenta» y no
 * «Cotización» (`titleKey`), la leyenda dice que el importe final es el del
 * ticket de venta (`disclaimerKey`), y van la mesa y «Cuenta 2 de 3» como
 * anotaciones del módulo. Los renglones, el impuesto y el total son los de la
 * cotización.
 *
 * F10-RESTO-CUENTAS: con mesas unidas, debajo de la mesa va «Unión de: Mesa 1,
 * Mesa 2» (la principal y luego las unidas en el orden del salón), solo
 * mientras la cuenta de la mesa sigue ABIERTA: un puntero a una cuenta que ya
 * se cerró no une nada (F9-RESTO-36), así que con ella cerrada puede mentir.
 *
 * Lo pide quien atiende (`restaurant:attend`): el módulo no necesita
 * `pos:quote`, porque la cotización es interna. La cuenta a pagar de una
 * sucursal fuera del alcance del usuario no existe para él (404).
 */
@Injectable()
export class CheckTicketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: TicketService,
    private readonly i18n: I18nService,
  ) {}

  async ticket(
    user: AuthUser,
    scope: UserScope,
    checkId: string,
    width: TicketWidth,
    locale: Locale,
  ): Promise<{ body: Buffer; filename: string }> {
    const cuenta = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const aPagar = await tx.restaurantCheck.findFirst({
        where: { id: checkId, tenantId: user.tenantId, order: enElAlcance(scope) },
        select: {
          checkNo: true,
          quoteId: true,
          orderId: true,
          order: {
            select: {
              status: true,
              table: { select: { name: true } },
              // El orden del salón, el mismo del detalle (F9-RESTO-42).
              joinedTables: {
                select: { name: true },
                orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
              },
            },
          },
        },
      });
      if (aPagar === null) {
        throw new NotFoundException({ message: "restaurant.check_not_found" });
      }
      // El «de 3»: el número más alto entre las cuentas a pagar vivas, el
      // mismo que dice el ticket de la venta (F9-RESTO-16).
      const vivas = await tx.restaurantCheck.aggregate({
        where: {
          orderId: aPagar.orderId,
          tenantId: user.tenantId,
          canceledAt: null,
          quote: { status: { not: "canceled" } },
        },
        _max: { checkNo: true },
      });
      return { ...aPagar, de: Math.max(vivas._max.checkNo ?? 1, aPagar.checkNo) };
    });

    const t = (key: string, args?: Record<string, unknown>) =>
      this.i18n.translate(key, { lang: locale, ...(args !== undefined && { args }) }) as string;
    const unidas =
      cuenta.order.status === "open"
        ? joinedTablesValue([
            cuenta.order.table.name,
            ...cuenta.order.joinedTables.map((m) => m.name),
          ])
        : null;
    const annotations: TicketAnnotation[] = [
      {
        labelKey: TABLE_LABEL_KEY,
        value: tableAnnotationValue(cuenta.order.table.name, this.i18n),
        emphasis: true,
      },
      ...(unidas === null
        ? []
        : [{ labelKey: "restaurant.saleAnnotation.joined", value: unidas, emphasis: false }]),
      ...(cuenta.de > 1
        ? [
            {
              labelKey: "restaurant.saleAnnotation.check",
              value: t("restaurant.saleAnnotation.checkOf", { n: cuenta.checkNo, m: cuenta.de }),
              emphasis: false,
            },
          ]
        : []),
    ];
    return this.tickets.quoteTicket(user, cuenta.quoteId, width, (key) => t(key), {
      titleKey: "restaurant.checkTicket.title",
      disclaimerKey: "restaurant.checkTicket.disclaimer",
      annotations,
    });
  }
}
