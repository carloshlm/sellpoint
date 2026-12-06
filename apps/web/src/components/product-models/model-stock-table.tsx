import { formatQuantityWithDecimals } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ProductModelStock } from "@/lib/product-models/api";
import { cn } from "@/lib/utils";

type StockCell = ProductModelStock["variants"][number];

/**
 * F10-VARIANT-10 — la existencia del modelo como tabla de sus ejes: una talla
 * por renglón y un color por columna (con un solo eje, una columna de
 * existencia). Es lo que la tienda de ropa extraña hoy: ver de un vistazo
 * qué talla y qué color se acabaron.
 *
 * - Cada celda es su variante: un enlace a la ficha de ese producto, donde
 *   viven su kardex y su existencia por sucursal.
 * - Una celda en 0 se distingue (rojo): «no hay» es lo que se busca en esta
 *   tabla, y un cero gris entre cuatros no se ve.
 * - Una combinación sin variante vigente (su valor se quitó) dice «—»: no es
 *   un cero, es algo que ya no se vende.
 *
 * La pinta con lo que manda el API (`GET /product-models/:id/stock`): los
 * ejes con sus valores vigentes en orden, y la cantidad de cada variante.
 */
export function ModelStockTable({ stock }: { stock: ProductModelStock }) {
  const { t } = useTranslation();
  const [filas, columnas] = stock.axes;

  if (filas === undefined || stock.variants.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("products.models.stock.empty")}</p>;
  }

  const celdaDe = (values: string[]) =>
    stock.variants.find((variant) => variant.values.join("\u0000") === values.join("\u0000"));

  return (
    <Table
      aria-label={
        columnas === undefined
          ? t("products.models.stock.tableLabelOneAxis", { rows: filas.name })
          : t("products.models.stock.tableLabel", { rows: filas.name, columns: columnas.name })
      }
    >
      <TableHeader>
        <TableRow>
          <TableHead>
            {columnas === undefined
              ? filas.name
              : t("products.models.stock.corner", { rows: filas.name, columns: columnas.name })}
          </TableHead>
          {columnas === undefined ? (
            <TableHead className="text-right">{t("products.models.stock.quantity")}</TableHead>
          ) : (
            columnas.values.map((valor) => (
              <TableHead key={valor} className="text-right">
                {valor}
              </TableHead>
            ))
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {filas.values.map((fila) => (
          <TableRow key={fila}>
            <TableHead scope="row" className="font-medium text-foreground">
              {fila}
            </TableHead>
            {(columnas === undefined ? [[fila]] : columnas.values.map((col) => [fila, col])).map(
              (values) => (
                <TableCell key={values.join("\u0000")} className="text-right tabular-nums">
                  <StockLink cell={celdaDe(values)} />
                </TableCell>
              ),
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function StockLink({ cell }: { cell: StockCell | undefined }) {
  const { t } = useTranslation();
  if (cell === undefined) {
    return (
      <span className="text-muted-foreground" title={t("products.models.stock.missing")}>
        —
      </span>
    );
  }
  const cantidad = Number(cell.quantity);
  return (
    <Link
      to="/catalog/products"
      search={{ open: cell.id }}
      aria-label={
        cantidad === 0
          ? t("products.models.stock.cellEmpty", { sku: cell.sku })
          : t("products.models.stock.cell", {
              sku: cell.sku,
              quantity: formatQuantityWithDecimals(cell.quantity, 0),
            })
      }
      className={cn(
        "underline-offset-4 hover:underline",
        cantidad <= 0 && "font-semibold text-destructive",
      )}
    >
      {formatQuantityWithDecimals(cell.quantity, 0)}
    </Link>
  );
}
