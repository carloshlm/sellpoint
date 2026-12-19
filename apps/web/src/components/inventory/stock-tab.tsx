import { formatQuantity, formatQuantityWithUnit } from "@sellpoint/shared";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { resolveUiLocale } from "@/lib/accept-language";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import { formatBusinessDate, formatCalendarDate } from "@/lib/inventory/format-date";
import type { StockLotRow, StockRow } from "@/lib/inventory/kardex-api";
import { useInTransit, useStock } from "@/lib/inventory/kardex-hooks";
import { useAuthStore } from "@/stores/auth.store";
import { LotAssigner } from "./lot-assigner";
import { LotEditor } from "./lot-editor";

/**
 * La fila de una sucursal con lo que NO tiene lote (Carlos, 2026-10-31): el
 * total menos lo que está en lotes. El API lo manda en los productos con lote,
 * y en `null` cuando los lotes cubren todo el saldo.
 */

/**
 * Lo que identifica un RENGLÓN de lote: lote + almacén + ubicación, la misma
 * clave única de `stock_lots`. El `lotId` solo no alcanza: el mismo lote vive
 * en varios almacenes y ubicaciones (Carlos, 2026-09-14: abrir uno abría un
 * editor bajo cada renglón de ese lote).
 */
const claveDeRenglon = (warehouseId: string, lot: StockLotRow) =>
  `${warehouseId}|${lot.lotId}|${lot.location}`;

/**
 * F3-KARDEX-05 — dónde está el stock de un producto.
 *
 * **Los almacenes en CERO se muestran.** "Nunca llegó a esta bodega" y "se
 * agotó en esta bodega" piden decisiones distintas, y sin la fila no se
 * distinguen. Por eso el servidor devuelve una fila por almacén del alcance y
 * `updatedAt: null` cuando nunca se movió nada.
 *
 * En productos con lote, el PRIMERO de la lista se marca: es el que el sistema
 * va a descontar (FEFO). Decirlo evita la sorpresa de ver salir una partida
 * distinta de la que uno tenía en mente.
 *
 * Lo que la sucursal tiene SIN lote va en su propio renglón, «Sin lote», antes
 * que los lotes: la venta lo toma primero (Carlos, 2026-10-31), así que cuando
 * existe es el que lleva «Se descuenta primero».
 */
export function StockTab({ productId }: { productId: string }) {
  const { t, i18n } = useTranslation();
  const { has } = usePermissions();
  const timeZone = useAuthStore((s) => s.user?.tenant.timezone);
  const { data, isPending } = useStock(productId);
  const { data: transito } = useInTransit(productId);
  const [editando, setEditando] = useState<string | null>(null);
  const puedeEditar = has("inventory:movement");
  // F10-MANFIX-06: corregir un lote es de Plus (el PATCH lleva
  // `@RequiresFeature("lots")`). Quien bajó de plan sigue VIENDO sus lotes,
  // pero el botón se ve apagado con su aviso en vez de llevarlo a un 402.
  const { hasFeature } = usePlan();
  const lotesEnPlan = hasFeature("lots");

  if (isPending) {
    return <TableSkeleton columns={3} />;
  }
  // Si la consulta falló no hay nada que mostrar: la silueta es para la espera,
  // no para el error, y latiendo para siempre diría que algo viene en camino.
  if (data === undefined) {
    return null;
  }

  // La unidad va SIEMPRE con su cantidad (`formatQuantityWithUnit`): el plural
  // lo decide el número, no la unidad. «1 pieza», «2 piezas». Defecto que la
  // prueba de punta a punta destapó el 2026-08-21 en el carrito y que estaba
  // repetido en cada pantalla que imprime un saldo.

  // Un compuesto no tiene saldo propio: se arma al consumirlo. Lo que importa
  // es cuántas unidades salen con lo que hay, y qué componente lo limita.
  if (data.isComposite) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm">
          {t("inventory.kardex.assemblable", { units: data.availability?.units ?? 0 })}
        </p>
        {data.availability?.limitingComponent != null && (
          <p className="text-muted-foreground text-sm">
            {t("inventory.kardex.limitedBy", {
              sku: data.availability.limitingComponent.sku,
              name: data.availability.limitingComponent.name,
            })}
          </p>
        )}
      </div>
    );
  }

  const enTransito = transito?.rows.find((row) => row.productId === productId);
  const hayLotes = data.rows.some((row) => (row.lots ?? []).length > 0);
  const haySinLote = data.rows.some((row) => typeof row.unlottedQuantity === "string");

  return (
    <div className="flex flex-col gap-4">
      <ScrollableTable>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="px-2 py-2 font-medium">{t("inventory.kardex.warehouse")}</th>
              <th className="px-2 py-2 font-medium">{t("inventory.kardex.quantity")}</th>
              <th className="px-2 py-2 font-medium">{t("inventory.kardex.stockUpdated")}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row: StockRow) => (
              <Fragment key={row.warehouseId}>
                {/* Encabezado de GRUPO, no una fila más (Carlos, 2026-08-24):
                    con varios almacenes y sus lotes intercalados, «Almacén
                    Sur» y «ST1» pesaban lo mismo y la tabla era una lista
                    plana. La banda con fondo y la negrita dicen dónde termina
                    un almacén y empieza el siguiente; los lotes cuelgan
                    debajo, claros e indentados. */}
                <tr
                  data-testid={`warehouse-row-${row.warehouseId}`}
                  className="border-b bg-muted/60 font-medium last:border-0"
                >
                  <td className="px-2 py-2">{row.name}</td>
                  <td className="px-2 py-2">
                    {formatQuantityWithUnit(row.quantity, data.baseUnit, resolveUiLocale(i18n))}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">
                    {/* `null` no es una fecha vieja: nunca se movió nada acá. */}
                    {row.updatedAt === null
                      ? t("inventory.kardex.stockNever")
                      : formatBusinessDate(row.updatedAt, resolveUiLocale(i18n), timeZone)}
                  </td>
                </tr>
                {/* Sin código ni caducidad que corregir: no es un lote, es lo
                    que todavía no tiene uno. Lo que sí se puede es PONÉRSELO
                    (Carlos, 2026-12-19): las piezas que entraron antes de
                    prender el control por lote. */}
                {typeof row.unlottedQuantity === "string" && (
                  <tr className="border-b border-dashed last:border-0 text-xs">
                    <td className="py-1 pl-6">
                      {t("inventory.kardex.noLot")}
                      <Badge data-testid="fefo-first" variant="default" className="ml-2">
                        {t("inventory.kardex.fefoFirst")}
                      </Badge>
                    </td>
                    <td className="py-1">{formatQuantity(row.unlottedQuantity, data.baseUnit)}</td>
                    <td className="py-1 text-muted-foreground">
                      —
                      {puedeEditar && (
                        <button
                          type="button"
                          disabled={!lotesEnPlan}
                          title={lotesEnPlan ? undefined : t("inventory.kardex.assignLotNotInPlan")}
                          onClick={() => {
                            const clave = `${row.warehouseId}|sin-lote`;
                            setEditando(editando === clave ? null : clave);
                          }}
                          className="ml-2 underline disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {t("inventory.kardex.assignLot")}
                        </button>
                      )}
                    </td>
                  </tr>
                )}
                {typeof row.unlottedQuantity === "string" &&
                  editando === `${row.warehouseId}|sin-lote` && (
                    <tr>
                      <td colSpan={3} className="py-2">
                        <LotAssigner
                          productId={productId}
                          warehouseId={row.warehouseId}
                          unlotted={Number(row.unlottedQuantity)}
                          knownLots={data.rows.flatMap((r) => r.lots ?? [])}
                          onClose={() => setEditando(null)}
                        />
                      </td>
                    </tr>
                  )}
                {(row.lots ?? []).map((lot, index, lots) => {
                  const clave = claveDeRenglon(row.warehouseId, lot);
                  return (
                    <Fragment key={clave}>
                      <tr className="border-b border-dashed last:border-0 text-xs">
                        <td className="py-1 pl-6">
                          {lot.lotCode}
                          {lot.location !== "" && (
                            <span className="ml-2 text-muted-foreground">{lot.location}</span>
                          )}
                          {/* El primero FEFO es el que el sistema va a descontar,
                              salvo que haya saldo sin lote: ese sale antes. La venta
                              se salta los lotes vencidos, así que la marca es del
                              primero que NO lo está. */}
                          {index === lots.findIndex((l) => !l.expired) &&
                            typeof row.unlottedQuantity !== "string" && (
                              <Badge data-testid="fefo-first" variant="default" className="ml-2">
                                {t("inventory.kardex.fefoFirst")}
                              </Badge>
                            )}
                          {/*
                            Vencido y por-vencer son estados EXCLUYENTES y con
                            colores distintos: el amarillo dice «apúrate», el rojo
                            dice «no lo vendas». Pintar de amarillo algo que ya
                            venció invita a dejarlo salir — y FEFO lo despacha
                            primero, así que es justo el que más urge distinguir.
                          */}
                          {lot.expired && (
                            <Badge data-testid="expired" variant="destructive" className="ml-2">
                              {t("inventory.kardex.expired")}
                            </Badge>
                          )}
                          {lot.expiringSoon && (
                            <Badge data-testid="expiring-soon" variant="warning" className="ml-2">
                              {t("inventory.kardex.expiringSoon")}
                            </Badge>
                          )}
                        </td>
                        <td className="py-1">{formatQuantity(lot.quantity, data.baseUnit)}</td>
                        <td className="py-1 text-muted-foreground">
                          {lot.expiresAt === null
                            ? "—"
                            : formatCalendarDate(lot.expiresAt, resolveUiLocale(i18n))}
                          {puedeEditar && (
                            <button
                              type="button"
                              disabled={!lotesEnPlan}
                              // Sin `pointer-events-none` a propósito: el
                              // `title` tiene que aparecer al pasar el cursor.
                              title={
                                lotesEnPlan ? undefined : t("inventory.kardex.editLotNotInPlan")
                              }
                              onClick={() => setEditando(editando === clave ? null : clave)}
                              className="ml-2 underline disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {t("inventory.kardex.editLot")}
                            </button>
                          )}
                        </td>
                      </tr>
                      {/* Justo debajo del renglón que se tocó: el lote se corrige en
                      todos sus almacenes, pero se edita desde donde se miró. */}
                      {editando === clave && (
                        <tr>
                          <td colSpan={3} className="py-2">
                            <LotEditor
                              productId={productId}
                              lot={lot}
                              onClose={() => setEditando(null)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t font-medium">
              <td className="px-2 py-2">{t("inventory.kardex.stockTotal")}</td>
              <td className="px-2 py-2">
                {formatQuantityWithUnit(data.total, data.baseUnit, resolveUiLocale(i18n))}
                {data.belowMin && (
                  <Badge
                    data-testid="below-min"
                    variant="destructive"
                    className="ml-2"
                    title={t("inventory.kardex.belowMinTitle", { min: data.stockMin })}
                  >
                    {t("inventory.kardex.belowMin")}
                  </Badge>
                )}
              </td>
              <td />
            </tr>
            {enTransito !== undefined && (
              <tr data-testid="in-transit" className="text-muted-foreground">
                <td className="px-2 py-2" title={t("inventory.kardex.inTransitHint")}>
                  {t("inventory.kardex.inTransit")}
                </td>
                <td className="px-2 py-2">
                  {formatQuantityWithUnit(
                    enTransito.quantity,
                    data.baseUnit,
                    resolveUiLocale(i18n),
                  )}
                </td>
                <td />
              </tr>
            )}
          </tfoot>
        </table>
      </ScrollableTable>
      {/* El porqué de los «Editar lote» apagados, UNA vez bajo la tabla y no
          en cada renglón. Un botón gris sin explicación se lee como un bug. */}
      {puedeEditar && !lotesEnPlan && hayLotes && (
        <p className="text-muted-foreground text-xs">{t("inventory.kardex.editLotNotInPlan")}</p>
      )}
      {puedeEditar && !lotesEnPlan && haySinLote && (
        <p className="text-muted-foreground text-xs">{t("inventory.kardex.assignLotNotInPlan")}</p>
      )}
      {has("inventory:movement") && (
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link to="/movements/entries">{t("inventory.kardex.registerEntry")}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/movements/exits">{t("inventory.kardex.registerExit")}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
