import { barcodeSearchForms, POS_MODEL_RESULTS, QUOTE_FOLIO_PREFIXES } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { basePresentationIds } from "../products/base-unit";
import { MODEL_SEARCH_ORDER, modelSearchWhere } from "../products/product-model-search";
import { contextoFiscal, impuestoDeItem } from "./tax-resolver";
import { sellableStock } from "./warehouse-availability";

/**
 * F4-CART-01 — el buscador del mostrador.
 *
 * ── Una sola caja de texto, varias maneras de buscar ────────────────────
 *
 * El cajero tiene UN input y lo usa para todo: escanea una caja, teclea un
 * SKU, escribe media palabra del nombre, pide un servicio, o tipea el folio
 * de una cotización que el cliente trae impresa. Todos esos son la misma
 * acción para quien está atrás del mostrador — "encontrame esto" — y por eso
 * no puede haber cinco campos.
 *
 * Lo que sí hay son cinco **strategies**, y el texto decide cuál corre. El
 * patrón importa por lo que permite después: `PrescriptionLookup` de F9 —"traé
 * lo que dice esta receta"— es una entrada más en la lista de abajo, sin tocar
 * el controller ni el input.
 *
 * ── Exactas y difusas: por qué hay dos clases ───────────────────────────
 *
 * Un código de barras identifica UNA presentación; un SKU, UN producto; un
 * folio, UNA cotización. Ante un acierto así no hay nada que elegir y la
 * búsqueda **corta** (`exclusive`) — el POS puede mandar eso derecho al
 * carrito, que es lo que hace que escanear se sienta instantáneo.
 *
 * Escribir "coca" es otra cosa: es una lista para que una persona elija. Ahí
 * las strategies difusas corren TODAS y sus resultados se suman, porque
 * "masaje" tiene que encontrar el servicio aunque también haya un producto que
 * se llame parecido.
 *
 * ── Todo pasa por el almacén del TURNO ──────────────────────────────────
 *
 * No es un filtro más: es la razón por la que el turno existe. Ofrecer algo
 * que no está en la bodega desde la que se está vendiendo termina en un cobro
 * que falla, y el cajero descubriéndolo con el cliente enfrente.
 */

/**
 * `model` no es una strategy de la cadena: es la marca de lo que la caja pidió
 * al abrir un modelo con tallas y colores (`modelVariants`, F10-VARIANT-12).
 */
export const LOOKUP_KINDS = ["barcode", "sku", "text", "service", "quote", "model"] as const;
export type LookupKind = (typeof LOOKUP_KINDS)[number];

/** Una presentación vendible, con su precio y su código. */
export interface LookupPresentation {
  id: string;
  name: string;
  factor: string;
  price: string | null;
  barcode: string | null;
  isDefaultSale: boolean;
  allowFractionalInput: boolean;
  /**
   * F10-BULK — la presentación base del producto (`basePresentationIds`). Solo
   * ahí el teclado ofrece «kg | g»: en «Bolsa 1 Kg», aunque valga 1, la
   * cantidad son bolsas.
   */
  isBase: boolean;
}

/**
 * F4-TAX-08/16 — el impuesto del ítem, para que el carrito calcule con la
 * MISMA aritmética que el servidor (`splitLineTax`). En producto y servicio
 * es el grupo VIGENTE (se relee al cobrar, como el precio); en el concepto
 * es el CONGELADO en la cotización.
 */
export interface LookupItemTax {
  groupCode: string | null;
  components: { code: string; name: string; rate: string }[];
}

export interface LookupProductItem {
  tax?: LookupItemTax | null;
  /**
   * El renglón de la cotización del que salió (F4-CONCEPT-10). Solo lo trae
   * `forSale`: es el rastro que la venta guarda para saber qué módulo lo
   * emitió. Ninguna strategy de búsqueda lo pone.
   */
  quoteLineId?: string;
  type: "product";
  matchedBy: LookupKind;
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isComposite: boolean;
  /** Vendible HOY en el almacén del turno, en unidad base. */
  available: string;
  /** Lo que hay pero está vencido. Ver `SellableStock.expired`. */
  expired: string;
  presentations: LookupPresentation[];
  /**
   * Cuando el acierto fue por código de barras, CUÁL presentación lo llevaba.
   * El carrito la preselecciona: escanear la caja de 12 no puede preseleccionar
   * la pieza suelta.
   */
  matchedPresentationId: string | null;
}

export interface LookupServiceItem {
  tax?: LookupItemTax | null;
  /**
   * El renglón de la cotización del que salió (F4-CONCEPT-10). Solo lo trae
   * `forSale`: es el rastro que la venta guarda para saber qué módulo lo
   * emitió. Ninguna strategy de búsqueda lo pone.
   */
  quoteLineId?: string;
  type: "service";
  matchedBy: LookupKind;
  id: string;
  code: string;
  name: string;
  price: string | null;
}

export interface LookupQuoteItem {
  type: "quote";
  matchedBy: LookupKind;
  id: string;
  folio: string;
  status: string;
  total: string;
  lineCount: number;
}

/**
 * F4-CONCEPT-05 — la línea de concepto de una cotización, lista para el
 * carrito. NINGUNA strategy la produce: solo `QuotesService.forSale`, porque
 * un concepto no existe en el catálogo — existe en el papel. `id` es el de la
 * línea de la cotización, y es lo que la venta manda como `quoteLineId`.
 */
export interface LookupConceptItem {
  tax?: LookupItemTax | null;
  type: "concept";
  matchedBy: "quote";
  id: string;
  description: string;
  unitPrice: string;
  sourceModule: string | null;
}

export type LookupItem =
  | LookupProductItem
  | LookupServiceItem
  | LookupQuoteItem
  | LookupConceptItem;

export interface LookupContext {
  tx: Prisma.TransactionClient;
  tenantId: string;
  /** El del TURNO. No el asignado del usuario, no "todos". */
  warehouseId: string;
  q: string;
  limit: number;
  /**
   * La MISMA regla que el cobro (`allowNegative` en sales.service): vende sin
   * validar stock quien no tiene control de inventario en su plan o quien
   * prendió «Vender sin existencias». Si el buscador filtrara con otra regla,
   * el toggle mentiría: escondería lo que la caja sí cobraría.
   */
  allowNegative: boolean;
  /**
   * También lo que no tiene precio. Solo lo pide quien NO va a cobrar lo que
   * encuentra: el médico de un consultorio que receta sin vender medicamentos.
   */
  includeUnpriced?: boolean;
  /**
   * F10-VARIANT-14 — la caja ya ofrece arriba los modelos que coinciden: la
   * búsqueda por texto deja fuera sus variantes (`textSearchLookup`).
   */
  groupModels?: boolean;
}

export interface LookupStrategy {
  readonly kind: LookupKind;
  /** ¿Este texto es para mí? Pura: sin base, sin red — por eso se testea sola. */
  readonly matches: (q: string) => boolean;
  /** ¿Un acierto mío cierra la búsqueda? */
  readonly exclusive: boolean;
  readonly run: (ctx: LookupContext) => Promise<LookupItem[]>;
}

// ─────────────────────────────────────────────────────────────────────────
// El reconocimiento del texto — puro
// ─────────────────────────────────────────────────────────────────────────

/**
 * `COT-000001`, o `QTE-000001` en un negocio que numera en inglés. Los
 * prefijos salen de `@sellpoint/shared` y no se escriben acá: el día que una
 * serie cambie de nombre, este reconocedor cambia con ella. Reconoce los de
 * TODOS los juegos: la búsqueda ya va acotada al negocio, así que el prefijo
 * del otro juego simplemente no encuentra nada.
 */
const PATRON_FOLIO_COTIZACION = new RegExp(`^(?:${QUOTE_FOLIO_PREFIXES.join("|")})-\\d+$`, "i");

export function pareceFolioDeCotizacion(q: string): boolean {
  return PATRON_FOLIO_COTIZACION.test(q.trim());
}

/**
 * Un código de barras es **todo dígitos** y de 6 a 14 — EAN-8, UPC-A, EAN-13.
 *
 * El largo mínimo no es capricho: sin él, teclear "12" dispararía una búsqueda
 * exacta de código de barras en cada pulsación. Y el filtro de "solo dígitos"
 * es lo que deja pasar los SKU alfanuméricos a su propia strategy en vez de
 * gastarlos acá.
 *
 * Un catálogo con códigos alfanuméricos no queda afuera: cae en
 * `TextSearchLookup`, que también mira `barcode`. Lo que se pierde es el atajo
 * exacto, no el resultado.
 */
const PATRON_CODIGO_BARRAS = /^\d{6,14}$/;

export function pareceCodigoDeBarras(q: string): boolean {
  return PATRON_CODIGO_BARRAS.test(q.trim());
}

/**
 * Un SKU candidato: sin espacios y con algo de cuerpo.
 *
 * Con espacios ya es una frase, y buscar la frase exacta como SKU no encuentra
 * nada — que es peor que no intentarlo, porque `SkuLookup` es EXCLUSIVA y un
 * acierto suyo corta la búsqueda difusa que sí habría servido.
 */
export function pareceSku(q: string): boolean {
  const limpio = q.trim();
  return limpio.length >= 2 && !/\s/.test(limpio);
}

// ─────────────────────────────────────────────────────────────────────────
// Las consultas
// ─────────────────────────────────────────────────────────────────────────

/**
 * El SELECT de un producto vendible.
 *
 * Exportado porque la cotización arma los MISMOS items para volcarlos al
 * carrito (F4-QUOTE-04): si cada uno pidiera sus propios campos, un día el
 * carrito recibiría de la cotización un objeto al que le falta algo y nadie
 * sabría por qué solo falla por ese camino.
 */
const SELECT_PRESENTACION = {
  id: true,
  name: true,
  factor: true,
  price: true,
  barcode: true,
  isDefaultSale: true,
  allowFractionalInput: true,
} as const;

export const SELECT_PRODUCTO = {
  id: true,
  sku: true,
  name: true,
  baseUnit: true,
  isComposite: true,
  taxGroupId: true,
  presentations: {
    where: { isActive: true, isSellable: true },
    select: SELECT_PRESENTACION,
    orderBy: { factor: "asc" },
  },
} as const;

/** Las presentaciones que esta búsqueda puede ofrecer. */
function offeredPresentations(ctx: Pick<LookupContext, "includeUnpriced">) {
  return ctx.includeUnpriced === true
    ? { isActive: true, OR: [{ isSellable: true }, { isDefaultSale: true, price: null }] }
    : { isActive: true, isSellable: true };
}

function selectProduct(ctx: Pick<LookupContext, "includeUnpriced">) {
  return {
    ...SELECT_PRODUCTO,
    presentations: { ...SELECT_PRODUCTO.presentations, where: offeredPresentations(ctx) },
  };
}

type ProductoCrudo = {
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isComposite: boolean;
  taxGroupId: string | null;
  presentations: {
    id: string;
    name: string;
    factor: Prisma.Decimal;
    price: Prisma.Decimal | null;
    barcode: string | null;
    isDefaultSale: boolean;
    allowFractionalInput: boolean;
  }[];
};

/**
 * Los productos crudos → items con su disponibilidad REAL en el almacén del
 * turno, y **sin lo que no se puede vender ahí**.
 *
 * El filtro va acá y no en el `where` de cada strategy porque la disponibilidad
 * no es una columna: un compuesto la deduce de sus componentes y un producto
 * con lotes descuenta lo vencido. Ninguna de las dos cosas se expresa en SQL
 * sobre `stock_by_warehouse` (ver `sellableStock`).
 *
 * Un producto SIN presentación vendible tampoco sale: no habría con qué
 * cobrarlo, y el 422 `pos.presentation_not_sellable` llegaría recién en la caja.
 */
export async function conDisponibilidad(
  ctx: Pick<LookupContext, "tx" | "tenantId" | "warehouseId" | "allowNegative">,
  productos: ProductoCrudo[],
  matchedBy: LookupKind,
  presentacionPorProducto: Map<string, string> = new Map(),
): Promise<LookupProductItem[]> {
  const vendibles = productos.filter((p) => p.presentations.length > 0);
  if (vendibles.length === 0) {
    return [];
  }

  const stock = await sellableStock(
    ctx.tx,
    ctx.tenantId,
    ctx.warehouseId,
    vendibles.map((p) => p.id),
  );
  // F4-TAX-16: el impuesto VIGENTE de cada producto (o el default), para que
  // el carrito calcule con la misma aritmética que el servidor.
  const fiscal = await contextoFiscal(
    ctx.tx,
    ctx.tenantId,
    vendibles.map((p) => p.taxGroupId),
  );
  const bases = await basePresentationIds(
    ctx.tx,
    vendibles.map((p) => p.id),
  );

  return (
    vendibles
      .map((p) => {
        const disponible = stock.get(p.id);
        return {
          type: "product" as const,
          matchedBy,
          id: p.id,
          tax: impuestoDeItem(fiscal, p.taxGroupId),
          sku: p.sku,
          name: p.name,
          baseUnit: p.baseUnit,
          isComposite: p.isComposite,
          available: (disponible?.available ?? 0).toString(),
          expired: (disponible?.expired ?? 0).toString(),
          presentations: p.presentations.map((pr) => ({
            id: pr.id,
            name: pr.name,
            factor: pr.factor.toString(),
            price: pr.price?.toString() ?? null,
            barcode: pr.barcode,
            isDefaultSale: pr.isDefaultSale,
            allowFractionalInput: pr.allowFractionalInput,
            isBase: bases.has(pr.id),
          })),
          matchedPresentationId: presentacionPorProducto.get(p.id) ?? null,
        };
      })
      // Con «Vender sin existencias» no se esconde nada: el disponible viaja
      // como es (0 incluido) y el cajero decide con el dato a la vista.
      .filter((item) => ctx.allowNegative || Number(item.available) > 0)
  );
}

/**
 * `BarcodeLookup` — lo que llega del escáner.
 *
 * Busca en `product_presentations.barcode`, que es donde vive el código en
 * este esquema: **el código identifica la PRESENTACIÓN, no el producto**. La
 * caja de 12 y la pieza suelta son dos códigos distintos del mismo producto, y
 * por eso el acierto viaja con `matchedPresentationId` — escanear la caja tiene
 * que preseleccionar la caja.
 *
 * El tablero hablaba de un `products.barcode` "legacy" como segundo intento.
 * **Esa columna nunca existió** en el esquema (verificado 2026-08-21): el
 * código de barras nació en la presentación con F2-PRESENT y ahí se quedó. No
 * se implementa un respaldo contra una columna fantasma.
 *
 * Se busca con TODAS las escrituras equivalentes del código (2026-09-30): un
 * UPC-A de 12 y su forma EAN-13 con cero delante son el mismo producto, y
 * cada lector entrega la que quiere — ver `barcodeSearchForms` en shared.
 */
const barcodeLookup: LookupStrategy = {
  kind: "barcode",
  matches: pareceCodigoDeBarras,
  exclusive: true,
  run: async (ctx) => {
    const presentaciones = await ctx.tx.productPresentation.findMany({
      where: {
        tenantId: ctx.tenantId,
        barcode: { in: barcodeSearchForms(ctx.q) },
        ...offeredPresentations(ctx),
        product: { isActive: true },
      },
      select: { id: true, productId: true, product: { select: selectProduct(ctx) } },
      take: ctx.limit,
    });
    if (presentaciones.length === 0) {
      return [];
    }

    const porProducto = new Map(presentaciones.map((p) => [p.productId, p.id]));
    return conDisponibilidad(
      ctx,
      presentaciones.map((p) => p.product),
      "barcode",
      porProducto,
    );
  },
};

/**
 * `SkuLookup` — el código que el negocio le puso al producto, o a una de sus
 * presentaciones (F10-PRESCODE). Exacto.
 *
 * El código de una presentación se comporta como su código de barras: trae el
 * producto con ESA presentación ya elegida («BOLSA10K» → la bolsa de 10 kg,
 * no el kilo). Un mismo código no puede ser a la vez sku de uno y código de
 * otra (`catalog-codes.ts`), así que a lo sumo uno de los dos caminos acierta.
 */
const skuLookup: LookupStrategy = {
  kind: "sku",
  matches: pareceSku,
  exclusive: true,
  run: async (ctx) => {
    const codigo = ctx.q.trim();
    const [productos, presentaciones] = await Promise.all([
      ctx.tx.product.findMany({
        where: {
          tenantId: ctx.tenantId,
          isActive: true,
          // `equals` con `insensitive`: el cajero no teclea mayúsculas.
          sku: { equals: codigo, mode: "insensitive" },
        },
        select: selectProduct(ctx),
        take: ctx.limit,
      }),
      ctx.tx.productPresentation.findMany({
        where: {
          tenantId: ctx.tenantId,
          code: { equals: codigo, mode: "insensitive" },
          ...offeredPresentations(ctx),
          product: { isActive: true },
        },
        select: { id: true, productId: true, product: { select: selectProduct(ctx) } },
        take: ctx.limit,
      }),
    ]);

    const porProducto = new Map(presentaciones.map((p) => [p.productId, p.id]));
    const sinRepetir = [
      ...productos.filter((p) => !porProducto.has(p.id)),
      ...presentaciones.map((p) => p.product),
    ];
    return conDisponibilidad(ctx, sinRepetir, "sku", porProducto);
  },
};

/**
 * `TextSearchLookup` — media palabra del nombre.
 *
 * `contains` genera ILIKE, que el índice trigram de F2-DB-04 sabe usar. Mira
 * también el código de barras porque un catálogo con códigos alfanuméricos no
 * dispara `BarcodeLookup` y tiene que encontrarse igual.
 */
const textSearchLookup: LookupStrategy = {
  kind: "text",
  matches: (q) => q.trim().length >= 2,
  exclusive: false,
  run: async (ctx) => {
    const aguja = ctx.q.trim();
    const modelosArriba = ctx.groupModels ? await modelosQueLaCajaOfrece(ctx) : [];
    const productos = await ctx.tx.product.findMany({
      where: {
        tenantId: ctx.tenantId,
        isActive: true,
        OR: [
          { sku: { contains: aguja, mode: "insensitive" } },
          { name: { contains: aguja, mode: "insensitive" } },
          { presentations: { some: { barcode: { contains: aguja, mode: "insensitive" } } } },
          // F10-PRESCODE: el código interno de la presentación, a medias.
          { presentations: { some: { code: { contains: aguja, mode: "insensitive" } } } },
        ],
        // En la base, `model_id NOT IN (…)` deja fuera también lo que no tiene
        // modelo (NULL): por eso el producto sin modelo va aparte.
        ...(modelosArriba.length > 0 && {
          AND: [{ OR: [{ modelId: null }, { modelId: { notIn: modelosArriba } }] }],
        }),
      },
      select: selectProduct(ctx),
      orderBy: { name: "asc" },
      take: ctx.limit,
    });
    return conDisponibilidad(ctx, productos, "text");
  },
};

/**
 * F10-VARIANT-14 — los modelos que la caja pinta arriba de la lista, con
 * «Elegir»: los mismos que da `GET /product-models` con lo que se escribió y
 * `POS_MODEL_RESULTS` por página. Sus variantes ya no salen en la lista:
 *
 * - la tabla de tallas y colores las muestra en su orden, con «Agotada»;
 * - en la lista ocupaban los lugares de `limit` (un tenis de 6 tallas × 4
 *   colores son 24) y dejaban fuera a los demás productos.
 *
 * El modelo que no cabe arriba deja sus variantes en la lista: sin renglón ni
 * variantes, no habría forma de venderlo buscándolo por nombre. Lo que solo
 * encuentra variantes («Negro», «TENRUN-27») no encuentra el modelo y las
 * sigue trayendo.
 */
async function modelosQueLaCajaOfrece(ctx: LookupContext): Promise<string[]> {
  const modelos = await ctx.tx.productModel.findMany({
    where: modelSearchWhere(ctx.tenantId, ctx.q),
    orderBy: MODEL_SEARCH_ORDER,
    take: POS_MODEL_RESULTS,
    select: { id: true },
  });
  return modelos.map((modelo) => modelo.id);
}

/**
 * `ServiceLookup` — lo que se cobra sin sacar nada del anaquel.
 *
 * El filtro por almacén es **explícito y al revés que el de usuarios**: sin
 * filas en `service_warehouses`, el servicio no se ofrece en ningún lado
 * (decisión de Carlos, 2026-08-19). Consecuencia directa: un almacén recién
 * creado nace SIN servicios, y un turno abierto ahí no ofrece ninguno. Eso no
 * es un error ni una lista rota — es la respuesta correcta, y el POS la muestra
 * vacía sin quejarse.
 */
const serviceLookup: LookupStrategy = {
  kind: "service",
  matches: (q) => q.trim().length >= 2,
  exclusive: false,
  run: async (ctx) => {
    const aguja = ctx.q.trim();
    const servicios = await ctx.tx.service.findMany({
      where: {
        tenantId: ctx.tenantId,
        isActive: true,
        warehouses: { some: { warehouseId: ctx.warehouseId } },
        OR: [
          { code: { contains: aguja, mode: "insensitive" } },
          { name: { contains: aguja, mode: "insensitive" } },
        ],
      },
      select: { id: true, code: true, name: true, price: true, taxGroupId: true },
      orderBy: { name: "asc" },
      take: ctx.limit,
    });
    const fiscal = await contextoFiscal(
      ctx.tx,
      ctx.tenantId,
      servicios.map((s) => s.taxGroupId),
    );

    return servicios.map((s) => ({
      type: "service" as const,
      matchedBy: "service" as const,
      id: s.id,
      tax: impuestoDeItem(fiscal, s.taxGroupId),
      code: s.code,
      name: s.name,
      price: s.price?.toString() ?? null,
    }));
  },
};

/**
 * `QuoteLookup` — el folio que el cliente trae impreso.
 *
 * Devuelve la CABECERA y nada más. Las líneas con sus precios recalculados
 * salen de `GET /pos/quotes/folio/:folio/for-sale` (F4-QUOTE-02), y tiene que
 * ser así: la cotización no congela precios, de modo que devolver acá las
 * líneas guardadas sería mostrar números viejos como si fueran los de hoy.
 *
 * **Sin filtro de almacén, a propósito.** Una cotización se hace en un almacén
 * y se puede cobrar en otro — el cliente cotiza en la sucursal y pasa por la
 * central. Lo que sí se resuelve contra el almacén del turno es la
 * DISPONIBILIDAD de sus líneas, y eso pasa al cargarla.
 */
const quoteLookup: LookupStrategy = {
  kind: "quote",
  matches: pareceFolioDeCotizacion,
  exclusive: true,
  run: async (ctx) => {
    const cotizacion = await ctx.tx.quote.findFirst({
      where: { tenantId: ctx.tenantId, folio: ctx.q.trim().toUpperCase() },
      select: {
        id: true,
        folio: true,
        status: true,
        total: true,
        _count: { select: { lines: true } },
      },
    });
    if (cotizacion === null) {
      return [];
    }

    return [
      {
        type: "quote" as const,
        matchedBy: "quote" as const,
        id: cotizacion.id,
        folio: cotizacion.folio,
        // Una `loaded` o `canceled` se DEVUELVE marcada, no se esconde: quien
        // busca un folio ya usado necesita enterarse de eso, no recibir un
        // "no existe" que lo mande a recapturar todo.
        status: cotizacion.status,
        total: cotizacion.total.toString(),
        lineCount: cotizacion._count.lines,
      },
    ];
  },
};

/**
 * F10-VARIANT-12 — las variantes de un modelo («Tenis Runner») que la caja
 * puede vender, para la tabla de tallas y colores del punto de venta.
 *
 * No es una strategy de la cadena: el texto no la elige, la pide la pantalla
 * al abrir el modelo. Pero cada variante es un producto completo, así que sale
 * por el MISMO `conDisponibilidad` que el buscador: la existencia del almacén
 * del turno, lo vencido aparte, y sin lo que la caja no vendería (agotado sin
 * «Vender sin existencias», o sin presentación vendible). La variante que no
 * llega es la que la pantalla pinta como agotada.
 *
 * Las archivadas (una talla que se quitó) son productos inactivos: no salen,
 * igual que en el buscador. El orden es el de su alta, que es el de la tabla.
 */
export async function modelVariants(
  ctx: Pick<LookupContext, "tx" | "tenantId" | "warehouseId" | "allowNegative">,
  modelId: string,
): Promise<LookupProductItem[]> {
  const productos = await ctx.tx.product.findMany({
    where: { tenantId: ctx.tenantId, modelId, isActive: true },
    select: selectProduct({}),
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return conDisponibilidad(ctx, productos, "model");
}

/**
 * La cadena, EN ORDEN.
 *
 * Las exclusivas primero y de la más específica a la más general: un texto que
 * es folio de cotización no es un SKU, y uno que es todo dígitos es un código
 * de barras antes que un SKU. Al final las difusas, que corren juntas.
 */
export const LOOKUP_STRATEGIES: readonly LookupStrategy[] = [
  quoteLookup,
  barcodeLookup,
  skuLookup,
  textSearchLookup,
  serviceLookup,
];
