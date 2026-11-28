import { ConflictException, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  FOLIO_PREFIX_SETS,
  type Locale,
  type SaleAnnotation,
  SUPPORTED_LOCALES,
} from "@sellpoint/shared";
import { I18nService } from "nestjs-i18n";
import { AuditService } from "../audit/audit.service";
import { type SaleHook, type SaleHookContext, SaleHooksRegistry } from "../pos/sale-hooks";

/** Lo que el gancho sabe de la cuenta a pagar que la venta cobró. */
interface CuentaCobrada {
  check_no: number;
  order_id: string;
  order_folio: string;
  warehouse_id: string;
  warehouse_name: string;
  table_name: string;
}

/** Cómo quedó la cuenta abierta después de esta venta. */
interface Saldo {
  /** El número más alto entre las cuentas a pagar vivas: el «de 3». */
  of: number;
  /** Renglones ni anulados ni cobrados: lo que todavía falta pagar. */
  pending_lines: number;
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
 */
@Injectable()
export class RestaurantSaleHook implements SaleHook, OnModuleInit {
  readonly sourceModule = "restaurant" as const;
  readonly readsItems = false;

  constructor(
    private readonly registry: SaleHooksRegistry,
    private readonly i18n: I18nService,
    private readonly auditService: AuditService,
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

    // La cotización de ESTA venta ya está `loaded` (la caja la marcó antes de
    // correr los ganchos): sus renglones ya no cuentan como pendientes.
    const [saldo] = await ctx.tx.$queryRaw<Saldo[]>`
      SELECT
        (SELECT COALESCE(max(c.check_no), 0)::int
           FROM restaurant_checks c
           JOIN quotes q ON q.id = c.quote_id
          WHERE c.order_id = ${cobrada.order_id}::uuid
            AND c.canceled_at IS NULL
            AND q.status <> 'canceled') AS of,
        (SELECT count(*)::int
           FROM restaurant_order_lines l
           LEFT JOIN restaurant_checks c ON c.id = l.check_id
           LEFT JOIN quotes q ON q.id = c.quote_id
          WHERE l.order_id = ${cobrada.order_id}::uuid
            AND l.voided_at IS NULL
            AND q.status IS DISTINCT FROM 'loaded') AS pending_lines`;

    if (saldo !== undefined && saldo.pending_lines === 0) {
      const cerrada = await ctx.tx.restaurantOrder.updateMany({
        where: { id: cobrada.order_id, tenantId: ctx.tenantId, status: "open" },
        data: { status: "closed", closedAt: ctx.sale.createdAt },
      });
      if (cerrada.count === 1) {
        await this.auditService.record(ctx.tx, {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action: "restaurant.order.close",
          resourceType: "restaurant_order",
          resourceId: cobrada.order_id,
          before: { folio: cobrada.order_folio, status: "open" },
          after: { status: "closed", saleFolio: ctx.sale.folio },
        });
      }
    }

    const anotaciones: SaleAnnotation[] = [
      {
        sourceModule: this.sourceModule,
        labelKey: "restaurant.saleAnnotation.table",
        value: this.nombreDeMesa(cobrada.table_name),
        emphasis: true,
      },
    ];
    const de = saldo?.of ?? 1;
    if (de > 1) {
      anotaciones.push({
        sourceModule: this.sourceModule,
        labelKey: "restaurant.saleAnnotation.check",
        value: this.i18n.translate("restaurant.saleAnnotation.checkOf", {
          lang: idiomaDeFolio(cobrada.order_folio),
          args: { n: cobrada.check_no, m: de },
        }) as string,
        emphasis: false,
      });
    }
    return anotaciones;
  }

  /**
   * El nombre de la mesa como va en el ticket, tras la etiqueta «Mesa». La
   * etiqueta se traduce al imprimir y casi todas las mesas se llaman «Mesa 4»
   * (el prefijo del alta en serie): sin quitarle esa palabra, el papel diría
   * «MESA MESA 4». Se quita solo si es la etiqueta en algún idioma y queda
   * algo después; «Terraza» queda «Terraza».
   */
  private nombreDeMesa(nombre: string): string {
    const limpio = nombre.trim();
    for (const lang of SUPPORTED_LOCALES) {
      const etiqueta = (
        this.i18n.translate("restaurant.saleAnnotation.table", { lang }) as string
      ).trim();
      const prefijo = `${etiqueta} `;
      if (
        etiqueta !== "" &&
        limpio.length > prefijo.length &&
        limpio.slice(0, prefijo.length).toLocaleLowerCase(lang) === prefijo.toLocaleLowerCase(lang)
      ) {
        return limpio.slice(prefijo.length).trim();
      }
    }
    return limpio;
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
