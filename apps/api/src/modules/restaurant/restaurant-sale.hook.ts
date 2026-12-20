import { ConflictException, Injectable, type OnModuleInit } from "@nestjs/common";
import { FOLIO_PREFIX_SETS, type Locale, type SaleAnnotation } from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { AuditService } from "../audit/audit.service";
import { type SaleHook, type SaleHookContext, SaleHooksRegistry } from "../pos/sale-hooks";
import { FloorMemo } from "./floor-memo";
import { cerrarCuentaAbierta, saldoDeCuenta } from "./order-balance";
import { joinedTablesValue, TABLE_LABEL_KEY, tableAnnotationValue } from "./table-label";

/** Lo que el gancho sabe de la cuenta a pagar que la venta cobró. */
interface CuentaCobrada {
  check_no: number;
  order_id: string;
  order_folio: string;
  warehouse_id: string;
  warehouse_name: string;
  table_name: string;
}

/**
 * F9-RESTO-16 — la venta cierra la cuenta y el ticket dice de qué mesa es
 * (ley 31; molde: `reception/reception-sale.hook.ts`).
 *
 * ── Lo que cuesta ───────────────────────────────────────────────────────
 *
 * El módulo viaja con el plan Plus, así que este gancho corre en CADA venta de
 * cada negocio en Plus, use mesas o no. Por eso no lee los renglones de la
 * venta (`readsItems: false`: la caja no los lee por él) y mira solo la
 * cotización que la venta cargó (`sale.quoteId`): una venta sin cotización no
 * le cuesta ni una consulta, y una con una cotización ajena, UNA.
 *
 * ── Lo que hace con una cuenta a pagar ──────────────────────────────────
 *
 * La cotización es del módulo y su `source_ref` es la cuenta a pagar
 * (F9-RESTO-14). Con el candado de la cuenta abierta (`FOR UPDATE`: una ronda
 * que llega en el mismo instante se forma detrás):
 *  (a) la venta tiene que ser de la sucursal de la mesa: si no, 409
 *      `restaurant.wrong_warehouse` y la venta se deshace entera (regla 2 del
 *      puerto): el inventario que bajaría es el de otra sucursal;
 *  (b) si ya no queda nada por cobrar (ni otra cuenta pendiente ni renglones
 *      sin cuenta), la cuenta abierta se cierra y la mesa queda libre;
 *  (c) devuelve la mesa, con énfasis, y «Cuenta 2 de 3» cuando la mesa pagó
 *      en más de una cuenta. Las guarda la venta: el ticket reimpreso las dice.
 *
 * F10-RESTO-CUENTAS: en ese orden, Mesa → «Unión de: Mesa 1, Mesa 2» (solo
 * con mesas unidas: la principal primero y las demás en el orden del salón)
 * → «Cuenta 2 de 4» → «Cobradas: 2 de 4» (las cuentas vivas cobradas,
 * contando esta, de las vivas; solo con más de una). Salen de la MISMA
 * consulta del saldo (`saldoDeCuenta`), sin una lectura más.
 *
 * ── El orden de los candados ────────────────────────────────────────────
 *
 * Cuando el gancho corre, la venta ya tiene tomada su cotización (la marcó
 * `loaded`); aquí toma la cuenta abierta. Ese es el orden de todo el módulo:
 * primero la cotización, después la cuenta (`tomarCotizaciones`,
 * `order-detail.ts`). Rehacer una cuenta a pagar y cancelar la cuenta lo
 * respetan, así que nunca esperan por la cotización con la cuenta tomada, y
 * la venta que llegó primero a la cotización termina sin error.
 */
@Injectable()
export class RestaurantSaleHook implements SaleHook, OnModuleInit {
  readonly sourceModule = "restaurant" as const;
  readonly readsItems = false;

  constructor(
    private readonly registry: SaleHooksRegistry,
    private readonly i18n: I18nService,
    private readonly auditService: AuditService,
    private readonly floorMemo: FloorMemo,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async afterSale(ctx: SaleHookContext): Promise<SaleAnnotation[]> {
    if (ctx.sale.quoteId === null) {
      return [];
    }
    const cotizacion = await ctx.tx.quote.findUnique({
      where: { id: ctx.sale.quoteId },
      select: { sourceModule: true, sourceRef: true },
    });
    if (cotizacion?.sourceModule !== this.sourceModule || cotizacion.sourceRef === null) {
      return [];
    }

    const [cobrada] = await ctx.tx.$queryRaw<CuentaCobrada[]>`
      SELECT c.check_no, o.id AS order_id, o.folio AS order_folio, o.warehouse_id,
             w.name AS warehouse_name, t.name AS table_name
        FROM restaurant_checks c
        JOIN restaurant_orders o ON o.id = c.order_id
        JOIN restaurant_tables t ON t.id = o.table_id
        JOIN warehouses w ON w.id = o.warehouse_id
       WHERE c.id = ${cotizacion.sourceRef}::uuid AND c.tenant_id = ${ctx.tenantId}::uuid
         FOR UPDATE OF o`;
    if (cobrada === undefined) {
      return [];
    }
    if (cobrada.warehouse_id !== ctx.sale.warehouseId) {
      throw new ConflictException({
        message: "restaurant.wrong_warehouse",
        args: { warehouse: cobrada.warehouse_name },
      });
    }
    // F10-SEC2-17: cobrar una cuenta a pagar cambia el salón (por cobrar →
    // ocupada, o la mesa libre): se tiran sus lecturas guardadas para que la
    // siguiente lo vea. Se agenda para DESPUÉS de confirmar la venta: tirarlas
    // aquí, dentro de la venta, dejaría que una lectura de ese instante guarde
    // la mesa de antes del cobro. Si la venta se deshace, no se tira nada.
    ctx.afterCommit(() => this.floorMemo.invalidate(ctx.tenantId));

    // La cotización de ESTA venta ya está `loaded` (la caja la marcó antes de
    // correr los ganchos): sus renglones ya no cuentan como pendientes, y
    // ella ya cuenta entre las cobradas.
    const saldo = await saldoDeCuenta(ctx.tx, ctx.tenantId, cobrada.order_id);
    if (saldo.pendingLines === 0) {
      await cerrarCuentaAbierta(ctx.tx, this.auditService, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        orderId: cobrada.order_id,
        folio: cobrada.order_folio,
        closedAt: ctx.sale.createdAt,
        after: { saleFolio: ctx.sale.folio },
      });
    }

    const anotaciones: SaleAnnotation[] = [
      {
        sourceModule: this.sourceModule,
        labelKey: TABLE_LABEL_KEY,
        value: tableAnnotationValue(cobrada.table_name, this.i18n),
        emphasis: true,
      },
    ];
    const unidas = joinedTablesValue([cobrada.table_name, ...saldo.joinedTables]);
    if (unidas !== null) {
      anotaciones.push({
        sourceModule: this.sourceModule,
        labelKey: "restaurant.saleAnnotation.joined",
        value: unidas,
        emphasis: false,
      });
    }
    const idioma = idiomaDeFolio(cobrada.order_folio);
    const de = Math.max(saldo.of, 1);
    if (de > 1) {
      anotaciones.push({
        sourceModule: this.sourceModule,
        labelKey: "restaurant.saleAnnotation.check",
        value: this.nDeM(idioma, cobrada.check_no, de),
        emphasis: false,
      });
    }
    if (saldo.liveChecks > 1) {
      anotaciones.push({
        sourceModule: this.sourceModule,
        labelKey: "restaurant.saleAnnotation.charged",
        value: this.nDeM(idioma, saldo.chargedChecks, saldo.liveChecks),
        emphasis: false,
        // Control interno (Carlos, 2026-12-01): en la pantalla de la caja, no en el papel.
        printed: false,
      });
    }
    return anotaciones;
  }

  /** «2 de 4» en el idioma de los papeles del negocio. */
  private nDeM(lang: Locale, n: number, m: number): string {
    return this.i18n.translate("restaurant.saleAnnotation.checkOf", {
      lang,
      args: { n, m },
    }) as string;
  }
}

/**
 * El idioma de los papeles del negocio, del folio de la cuenta (`CTA-` o
 * `TAB-`): el «2 de 3» del ticket se guarda como texto y se escribe en el
 * idioma de sus folios, el que fijó con su primer documento.
 */
function idiomaDeFolio(folio: string): Locale {
  const prefijo = folio.split("-")[0];
  const idioma = (Object.keys(FOLIO_PREFIX_SETS) as Locale[]).find(
    (lang) => FOLIO_PREFIX_SETS[lang].restaurant_order === prefijo,
  );
  return idioma ?? "es";
}
