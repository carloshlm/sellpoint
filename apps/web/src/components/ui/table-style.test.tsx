import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

/**
 * BARRERA de estilo de los listados (Carlos, 2026-09-02): toda tabla que
 * lista filas resalta la fila bajo el cursor y pinta su encabezado con un
 * fondo distinto. El componente `Table` lo trae de fábrica; las tablas crudas
 * de movimientos y del punto de venta lo toman de las MISMAS constantes, para
 * que nadie vuelva a tener un listado que se ve distinto al de al lado.
 */
describe("el estilo compartido de los listados", () => {
  it("el componente Table: encabezado con fondo y filas que se resaltan", () => {
    render(
      <Table>
        <TableHeader data-testid="head">
          <TableRow>
            <TableHead>Folio</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-testid="fila">
            <TableCell>ENT-1</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    expect(screen.getByTestId("head")).toHaveClass("bg-muted/40");
    // El encabezado no es una fila: no se resalta al pasar el cursor.
    expect(screen.getByTestId("head").className).toMatch(/hover:bg-transparent/);
    expect(screen.getByTestId("fila")).toHaveClass("hover:bg-muted/50");
  });

  const RAIZ = join(__dirname, "..");
  const fuente = (ruta: string): string => readFileSync(join(RAIZ, ruta), "utf8");

  /**
   * Carlos (2026-12-30): «Ampicilina/metamizol/guaifenesina/…» no lleva
   * espacios, así que ensanchaba la tabla y sacaba las últimas columnas de la
   * pantalla. Toda tabla con el nombre de un artículo lo parte igual.
   */
  it.each([
    "../routes/catalog.products.tsx",
    "catalog/composition-tab.tsx",
    "inventory/document-detail.tsx",
    "inventory/expiring-list.tsx",
    "product-models/model-prices-form.tsx",
    "product-models/product-model-form.tsx",
    "purchase-orders/purchase-order-lines-table.tsx",
    "purchase-orders/purchase-receipt-detail.tsx",
    "purchases/purchase-lines-table.tsx",
    "reports/report-table.tsx",
  ])("%s parte el nombre largo de un artículo con la constante compartida", (ruta) => {
    // Dos veces por lo menos: importada y usada.
    expect(fuente(ruta).match(/ITEM_NAME_CELL/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ["reports/items-report.tsx", "item"],
    ["reports/margins-report.tsx", "name"],
    ["reports/out-of-stock-report.tsx", "name"],
    ["reports/sales-lines-report.tsx", "name"],
    ["reports/stock-report.tsx", "name"],
  ])("%s marca la columna «%s» como nombre de artículo", (ruta, key) => {
    const columnas = fuente(ruta).match(new RegExp(`key: "${key}", header.*`, "g")) ?? [];
    expect(columnas.length).toBeGreaterThan(0);
    for (const columna of columnas) {
      expect(columna).toContain("itemName: true");
    }
  });

  it.each([
    "inventory/document-list.tsx",
    "inventory/transfers-list.tsx",
    "inventory/expiring-list.tsx",
    "pos/quotes-list.tsx",
    "pos/sales-history.tsx",
    "expenses/expenses-list.tsx",
    "purchases/purchase-list.tsx",
    "purchase-orders/purchase-order-list.tsx",
    "billing/payment-history-table.tsx",
    // Reportes: la MISMA tabla sirve a Ventas e Inventario, y al backoffice
    // (Carlos, 2026-09-04: se veían distintas a los demás listados).
    "reports/report-table.tsx",
  ])("%s toma el encabezado y el resaltado de las constantes compartidas", (ruta) => {
    const codigo = fuente(ruta);

    // USADAS en una clase, no solo importadas: un import huérfano no pinta nada.
    // Se busca el texto literal `${…}` dentro del CÓDIGO FUENTE, así que la
    // llave es el dato, no una interpolación olvidada.
    expect(codigo).toContain(`\${TABLE_HEAD_ROW}`);
    expect(codigo).toContain(`\${TABLE_ROW_HOVER}`);
    // Ninguna clase de encabezado ni de resaltado escrita a mano.
    expect(codigo).not.toMatch(/className="border-b text-left/);
  });
});
