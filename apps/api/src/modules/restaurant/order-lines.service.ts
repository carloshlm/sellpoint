import { Injectable, UnprocessableEntityException } from "@nestjs/common";
import type { RestaurantOrderDetail, RestaurantOrderLineInput } from "@sellpoint/shared";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import type { QuoteLineDto } from "../pos/dto/quote.dto";
import { QuotesService } from "../pos/quotes.service";
import { allowNegativeStock } from "../pos/stock-policy";
import { assertAlcanza } from "./committed-stock";
import type { OrderRoundDto } from "./dto/orders.dto";
import { assertAbierta, bloquearCuenta, detalleDeCuenta } from "./order-detail";

/**
 * F9-RESTO-10 — pedir: una RONDA de renglones a la cuenta abierta.
 *
 * ── Todo o nada ─────────────────────────────────────────────────────────
 *
 * La ronda es lo que la mesa pidió de un jalón, y se guarda entera o no se
 * guarda: un renglón inválido (producto inactivo, presentación no vendible,
 * sin existencias, una persona que no está en la mesa) rechaza la ronda
 * completa, en la misma transacción. Guardar «los que sí» dejaría al mesero
 * creyendo que la cocina recibió lo que no recibió.
 *
 * ── La caja decide qué se puede pedir ───────────────────────────────────
 *
 * Los renglones se resuelven con `QuotesService.resolverLineasParaModulo`
 * en la sucursal de la MESA: el mismo código con que la caja cotiza, así que
 * lo que la caja rechazaría (vencidos, presentaciones no vendibles, sin
 * existencias) aquí tampoco entra, con su mismo 422 del POS. Se guarda la
 * instantánea (`description`, `unit_price`, la presentación resuelta); el
 * precio que se cobra es el de la caja al cobrar (invariante 4).
 *
 * ── Numeración sin huecos ───────────────────────────────────────────────
 *
 * `line_no` sigue al último renglón de la cuenta, leído bajo el `FOR UPDATE`
 * de la cuenta: dos meseros que piden a la vez se forman y el segundo
 * numera después del primero.
 *
 * ── Lo que ya no alcanza (F9-RESTO-11) ──────────────────────────────────
 *
 * Como el inventario baja al cobrar, lo pedido en las cuentas abiertas de la
 * sucursal está COMPROMETIDO: la ronda que pida más de lo vendible menos lo
 * comprometido rebota con 422 `restaurant.not_enough_stock`, nombrando el
 * componente que falta (`committed-stock.ts`). Salvo que el negocio venda sin
 * existencias: la misma regla que la caja (`allowNegativeStock`), leída
 * fuera de la transacción como en la venta.
 *
 * Pedir no escribe inventario: lo pedido baja del almacén al cobrar
 * (invariante 3).
 */
@Injectable()
export class OrderLinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: QuotesService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async addRound(
    user: AuthUser,
    scope: UserScope,
    orderId: string,
    dto: OrderRoundDto,
  ): Promise<RestaurantOrderDetail> {
    const allowNegative = await allowNegativeStock(this.entitlements, this.prisma, user.tenantId);
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuenta = await bloquearCuenta(tx, user.tenantId, scope, orderId);
      assertAbierta(cuenta);
      for (const [i, linea] of dto.lines.entries()) {
        assertComensal(linea.seat, cuenta.guests, i);
      }

      const resueltas = await this.quotes.resolverLineasParaModulo(
        tx,
        user,
        cuenta.warehouseId,
        dto.lines.map(aLineaDeCaja),
      );
      if (!allowNegative) {
        await assertAlcanza(
          tx,
          user.tenantId,
          cuenta.warehouseId,
          resueltas.flatMap((r) =>
            r.productId === null ? [] : [{ productId: r.productId, quantityBase: r.quantityBase }],
          ),
        );
      }

      const ultimo = await tx.restaurantOrderLine.aggregate({
        where: { orderId: cuenta.id },
        _max: { lineNo: true },
      });
      const desde = (ultimo._max.lineNo ?? 0) + 1;
      await tx.restaurantOrderLine.createMany({
        data: resueltas.map((r, i) => {
          const pedida = dto.lines[i] as RestaurantOrderLineInput;
          return {
            tenantId: user.tenantId,
            orderId: cuenta.id,
            lineNo: desde + i,
            kind: r.kind,
            productId: r.productId,
            serviceId: r.serviceId,
            presentationId: r.presentationId,
            quantity: new Prisma.Decimal(pedida.quantity),
            seat: pedida.seat ?? null,
            note: notaLimpia(pedida.note),
            description: r.description,
            unitPrice: r.unitPrice,
            createdBy: user.userId,
          };
        }),
      });
      return detalleDeCuenta(tx, user.tenantId, cuenta.id, null, { allowNegative });
    });
  }
}

/** La persona del renglón tiene que estar en la mesa: de la 1 a la de `guests`. */
export function assertComensal(
  seat: number | null | undefined,
  guests: number,
  lineIndex?: number,
): void {
  if (seat !== null && seat !== undefined && seat > guests) {
    throw new UnprocessableEntityException({
      message: "restaurant.seat_out_of_range",
      args: { seat, guests, ...(lineIndex !== undefined && { lineIndex }) },
    });
  }
}

/** Una nota vacía no es nota. */
export function notaLimpia(note: string | null | undefined): string | null {
  return note === undefined || note === null || note === "" ? null : note;
}

/** El renglón de la cuenta, como lo resuelve la caja: sin persona ni nota, que son del módulo. */
function aLineaDeCaja(linea: RestaurantOrderLineInput): QuoteLineDto {
  return linea.serviceId !== undefined
    ? { serviceId: linea.serviceId, quantity: linea.quantity }
    : {
        productId: linea.productId,
        ...(linea.presentationId !== undefined && { presentationId: linea.presentationId }),
        quantity: linea.quantity,
      };
}
