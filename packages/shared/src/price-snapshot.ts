import type { TaxMode } from "./tax";

/**
 * F10-OFFLINE — el contrato de la copia del catálogo para consultar precios y
 * ubicación sin conexión: lo que manda `GET /pos/price-snapshot` y lo que el
 * equipo guarda en su IndexedDB.
 *
 * Es una LISTA BLANCA. Lo que está aquí termina guardado en el equipo, y sin
 * red lo ve cualquiera que lo tenga en la mano. Por eso nunca lleva costo,
 * existencias, proveedores ni datos de clientes, y un campo nuevo del catálogo
 * no llega al equipo sin que alguien lo agregue aquí, en el API y en la prueba
 * que compara las llaves exactas (`pos-price-snapshot.e2e-spec.ts`).
 */

/** Una presentación que la caja puede vender. */
export interface PriceSnapshotPresentation {
  id: string;
  name: string;
  /** Cuántas unidades base trae, en texto decimal. */
  factor: string;
  barcode: string | null;
  /** El código interno de la presentación (F10-PRESCODE). */
  code: string | null;
  /**
   * Lo que paga el cliente por UNA, con sus impuestos, en texto decimal. Lo
   * calcula el API con el mismo cálculo de la venta: el web no suma nada.
   * `null` = no tiene precio; un «0» escrito sí es precio.
   */
  price: string | null;
}

export interface PriceSnapshotProduct {
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  /** Dónde suele estar. `null` si no se capturó o si el negocio no usa ubicaciones. */
  location: string | null;
  /** El modelo con tallas y colores del que es variante. */
  model: { code: string; name: string } | null;
  /** Sus valores en el modelo («26», «Negro»); vacío si no es variante. */
  variantValues: string[];
  /** Vacío cuando el producto no se vende: se ve su nombre y su ubicación. */
  presentations: PriceSnapshotPresentation[];
}

export interface PriceSnapshotResponse {
  /** La hora del servidor. Es lo que el equipo manda como `since` la próxima vez. */
  generatedAt: string;
  /**
   * `true`: es el catálogo entero y reemplaza lo guardado. `false`: solo lo que
   * cambió. El API puede contestar `true` aunque se pida `since`: si cambiaron
   * los impuestos o la configuración del negocio, cambian todos los precios.
   */
  full: boolean;
  /** `excluded`: el catálogo guarda precios sin impuesto; `price` ya lo trae sumado. */
  taxMode: TaxMode;
  currency: string;
  products: PriceSnapshotProduct[];
  /** Los que se desactivaron: el equipo los quita. Vacío cuando `full`. */
  removedProductIds: string[];
}
