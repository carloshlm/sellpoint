import type { I18nService } from "nestjs-i18n";
import type { AuditService } from "../audit/audit.service";
import type { SaleHookContext, SaleHooksRegistry } from "../pos/sale-hooks";
import type { FloorMemo } from "./floor-memo";
import { RestaurantSaleHook } from "./restaurant-sale.hook";

/**
 * F9-RESTO-16 — lo que el gancho del restaurante le cuesta a la venta.
 *
 * El módulo viaja con el plan Plus: el gancho corre en CADA venta de cada
 * negocio en Plus, use mesas o no (invariante 10). Lo que este spec fija es
 * su presupuesto de lecturas con una transacción que anota cada modelo que se
 * toca: sin cotización, ninguno; con una cotización ajena al módulo, UNA
 * lectura y nada escrito. Lo que hace con una cuenta a pagar lo fija
 * `restaurant-sale.hook.integration.spec.ts` sobre Postgres.
 */

const TEXTOS: Record<string, Record<string, string>> = {
  es: { "restaurant.saleAnnotation.table": "Mesa" },
  en: { "restaurant.saleAnnotation.table": "Table" },
};

const i18n = {
  translate: (key: string, opciones: { lang: string }) => TEXTOS[opciones.lang]?.[key] ?? key,
} as unknown as I18nService;

/** Una transacción que anota lo que el gancho toca y contesta `quote.findUnique` con `cotizacion`. */
function transaccion(cotizacion: { sourceModule: string | null; sourceRef: string | null } | null) {
  const tocado: string[] = [];
  const tx = new Proxy(
    {},
    {
      get(_, modelo: string) {
        return new Proxy(
          {},
          {
            get(__, operacion: string) {
              return (...args: unknown[]) => {
                tocado.push(`${modelo}.${operacion}`);
                if (modelo === "quote" && operacion === "findUnique") {
                  return Promise.resolve(cotizacion);
                }
                return Promise.reject(
                  new Error(`no esperaba ${modelo}.${operacion}(${args.length})`),
                );
              };
            },
          },
        );
      },
    },
  );
  return { tx, tocado };
}

const contexto = (tx: unknown, quoteId: string | null) =>
  ({
    tx,
    tenantId: "t-1",
    userId: "u-1",
    timeZone: "America/Mexico_City",
    sale: { id: "s-1", folio: "VTA-000001", createdAt: new Date(), warehouseId: "w-1", quoteId },
    items: [],
  }) as unknown as SaleHookContext;

describe("RestaurantSaleHook: lo que cuesta en cada venta (F9-RESTO-16)", () => {
  const gancho = new RestaurantSaleHook(
    { register: jest.fn() } as unknown as SaleHooksRegistry,
    i18n,
    {} as AuditService,
    { invalidate: jest.fn() } as unknown as FloorMemo,
  );

  it("no le pide los renglones a la caja: declara readsItems en false", () => {
    expect(gancho.readsItems).toBe(false);
    expect(gancho.sourceModule).toBe("restaurant");
  });

  it("una venta sin cotización no hace ni una consulta", async () => {
    const { tx, tocado } = transaccion(null);

    await expect(gancho.afterSale(contexto(tx, null))).resolves.toEqual([]);

    expect(tocado).toEqual([]);
  });

  it("una venta con una cotización ajena al módulo hace UNA lectura y no escribe nada", async () => {
    const { tx, tocado } = transaccion({ sourceModule: null, sourceRef: null });

    await expect(gancho.afterSale(contexto(tx, "q-1"))).resolves.toEqual([]);

    expect(tocado).toEqual(["quote.findUnique"]);
  });

  it("la cotización del consultorio tampoco es suya: una lectura y nada más", async () => {
    const { tx, tocado } = transaccion({ sourceModule: "medical_clinic", sourceRef: "o-1" });

    await expect(gancho.afterSale(contexto(tx, "q-1"))).resolves.toEqual([]);

    expect(tocado).toEqual(["quote.findUnique"]);
  });
});
