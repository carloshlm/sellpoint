import { formatMoney, MONEY_DECIMALS, scaledInteger } from "@sellpoint/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { Download, Info } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { ITEM_NAME_CELL, TABLE_HEAD_ROW, TABLE_ROW_HOVER } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { resolveUiLocale } from "@/lib/accept-language";
import { useScopedCurrency } from "@/lib/admin/scope";
import { usePermissions } from "@/lib/auth/permissions";
import { downloadExpiring } from "@/lib/inventory/api";
import { formatCalendarDate } from "@/lib/inventory/format-date";
import { useCreateExpiredExit, useExpiring } from "@/lib/inventory/hooks";
import type { ExpiringRow } from "@/lib/inventory/types";
import { useKeptState } from "@/lib/nav/kept-filters";
import { useHasMultipleWarehouses } from "@/lib/warehouses/branches";
import { useScopedWarehouses } from "@/lib/warehouses/hooks";
import { useAuthStore } from "@/stores/auth.store";
import { ExpiredExitBar } from "./expired-exit-bar";
import { WarehouseSelect } from "./warehouse-select";

/**
 * F10-KPI-10 — cuánto vale lo que vence, sumado para la pantalla y para el
 * recuadro del panel (que lo importa de aquí: los dos tienen que dar el MISMO
 * número).
 *
 * Devuelve `null` si el valor no viajó en ninguna fila: sin `reports:read`
 * el API no lo manda, y un API anterior tampoco. En ese caso no hay nada que
 * enseñar, ni siquiera un «—».
 *
 * La suma va en centavos ENTEROS (`scaledInteger`, el mismo de los totales
 * del punto de venta): con flotantes, 0.10 + 0.20 ya no da 0.30. Una fila
 * sin costo (`value: null`) NO suma —no es un cero, es un «no sé»— y cuenta
 * en `uncostedProducts` una vez por producto, aunque salga en varios lotes.
 * `totalCents` es `null` si ninguna fila tiene costo: un total de $0.00
 * fingiría que lo que vence no vale nada.
 */
export function summarizeExpiringValue(
  rows: readonly ExpiringRow[],
): { totalCents: number | null; uncostedProducts: number } | null {
  if (!rows.some((row) => row.value !== undefined)) {
    return null;
  }
  let totalCents: number | null = null;
  const sinCosto = new Set<string>();
  for (const row of rows) {
    if (row.value === null || row.value === undefined) {
      sinCosto.add(row.productId);
    } else {
      totalCents = (totalCents ?? 0) + scaledInteger(row.value, MONEY_DECIMALS);
    }
  }
  return { totalCents, uncostedProducts: sinCosto.size };
}

/** Los plazos que la pantalla ofrece. Días y no fechas: nadie calcula nada. */
const PLAZOS = [7, 30, 90] as const;

/**
 * Lo YA vencido es su propio filtro y va PRIMERO (Carlos, 2026-09-15): no es
 * un plazo más corto, es la otra pregunta — «¿qué tengo que sacar hoy del
 * estante?». Se dice «Vencido» y no «Expirado»: en español «expirar» es de
 * plazos y contratos, la norma sanitaria habla de caducidad, y la tabla ya
 * marca «Vencido» en su etiqueta. En inglés sí es «Expired».
 */
type Filtro = "expired" | (typeof PLAZOS)[number];

/**
 * El dibujo de la casilla mide 16 px; lo que recibe el dedo, 36: el alto de un
 * renglón. Sin esto, en un celular cuesta marcar una docena sin fallarle.
 */
const TOUCH_CHECKBOX = "relative block after:absolute after:-inset-2.5 after:content-['']";

/** Un renglón es un lote EN un lugar: el mismo lote sale una vez por ubicación. */
const rowKey = (row: ExpiringRow) => JSON.stringify([row.lot.id, row.warehouse.id, row.location]);

/**
 * Solo lo vencido, y solo si no está ya en otra salida: lo que todavía se vende
 * se saca con una salida normal, con su propio motivo.
 */
const canWriteOff = (row: ExpiringRow) => row.expired && !row.draft;

/**
 * F3-LOTS-03 — qué está por vencerse, y qué hacer al respecto.
 *
 * **Lo ya vencido no se esconde.** Aparece junto a lo que está por vencer y se
 * marca, porque sigue en el estante: esconderlo por "ya pasó" es justo el error
 * que esta pantalla viene a evitar.
 *
 * F10-EXPIRED (Carlos, 2026-12-25) — lo vencido se ELIGE, uno por uno o todo,
 * y sale en una sola salida en borrador, con el motivo, los lotes y sus piezas
 * ya puestos. Antes cada renglón tenía su botón y creaba su propia salida: una
 * docena de caducados eran una docena de documentos.
 *
 * De UNA sucursal a la vez: con «Todas las sucursales» solo se consulta, y la
 * pantalla dice que elijas una. Quien da la salida coteja un estante, y una
 * salida por sucursal dejaba las demás abiertas, esperando a alguien más.
 */
export function ExpiringList() {
  const { t } = useTranslation();
  // 30 días al entrar: el plazo con el que se planea la semana. Lo vencido se
  // pide a propósito, no se impone al abrir.
  const [filtro, setFiltro] = useKeptState<Filtro>("expiresWithin", 30);
  const soloVencidos = filtro === "expired";
  // `null` es «Todas las sucursales»: no se manda, y el API junta el alcance.
  const [warehouseId, setWarehouseId] = useKeptState<string | null>("warehouseId", null);
  const consulta = {
    ...(soloVencidos ? { days: 0, onlyExpired: true } : { days: filtro }),
    ...(warehouseId !== null && { warehouseId }),
  };
  const [exportando, setExportando] = useState(false);
  const [errorExport, setErrorExport] = useState<string | null>(null);
  const { data, isPending } = useExpiring(consulta);
  const { has } = usePermissions();
  // Sin `warehouses:read` el selector no tiene lista que ofrecer.
  const severalWarehouses = useHasMultipleWarehouses();
  const canFilterByWarehouse = severalWarehouses && has("warehouses:read");
  const { data: branches } = useScopedWarehouses(canFilterByWarehouse);
  const currency = useScopedCurrency();
  // El locale de la CUENTA, como en los reportes.
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  // F10-KPI-10 — el dinero es de `reports:read`. El API ya no lo manda sin el
  // permiso; la pantalla tampoco lo enseña si llegara.
  const resumen = has("reports:read") ? summarizeExpiringValue(data ?? []) : null;
  const dinero = (valor: string) => formatMoney(Number(valor), currency, locale);
  // Dividir entre 100 solo para ESCRIBIR el total: la suma ya se hizo en enteros.
  const total =
    resumen?.totalCents == null ? null : formatMoney(resumen.totalCents / 100, currency, locale);

  const navigate = useNavigate();
  const writeOff = useCreateExpiredExit();
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const writable = has("inventory:movement") ? (data ?? []).filter(canWriteOff) : [];
  // Quien solo alcanza una sucursal no tiene nada que elegir: ya está en ella.
  const mustChooseBranch =
    canFilterByWarehouse && warehouseId === null && branches?.length !== 1 && writable.length > 0;
  // La sucursal sale de los renglones y no del filtro: es de donde se descuenta.
  const branch = writable[0]?.warehouse;
  const selectable =
    mustChooseBranch || writable.some((row) => row.warehouse.id !== branch?.id) ? [] : writable;
  // Se cruza con lo que hay AHORA en la lista: un lote que mientras tanto entró
  // en otra salida deja de estar elegido.
  const selection = selectable.filter((row) => selectedKeys.has(rowKey(row)));

  function select(keys: ReadonlySet<string>) {
    setSelectedKeys(keys);
    writeOff.reset();
  }

  /** Otra consulta es otra lista: no se da salida a algo que ya no se ve. */
  function applyFilter(change: () => void) {
    change();
    select(new Set());
  }

  function toggle(row: ExpiringRow, checked: boolean) {
    const keys = new Set(selectedKeys);
    if (checked) keys.add(rowKey(row));
    else keys.delete(rowKey(row));
    select(keys);
  }

  function submit() {
    if (branch === undefined) return;
    writeOff.mutate(
      {
        warehouseId: branch.id,
        lots: selection.map((row) => ({ lotId: row.lot.id, location: row.location })),
      },
      {
        onSuccess: ({ id }) =>
          void navigate({ to: "/movements/documents/$documentId", params: { documentId: id } }),
      },
    );
  }

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-xl">{t("inventory.expiring.title")}</h1>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={writeOff.isPending}
            onClick={() => applyFilter(() => setFiltro("expired"))}
            aria-pressed={soloVencidos}
            className={`rounded-md border border-input px-3 py-1.5 text-sm disabled:opacity-50 ${
              soloVencidos ? "bg-primary text-primary-foreground" : ""
            }`}
          >
            {t("inventory.expiring.expiredOnly")}
          </button>
          {PLAZOS.map((plazo) => (
            <button
              key={plazo}
              type="button"
              disabled={writeOff.isPending}
              onClick={() => applyFilter(() => setFiltro(plazo))}
              aria-pressed={filtro === plazo}
              className={`rounded-md border border-input px-3 py-1.5 text-sm disabled:opacity-50 ${
                filtro === plazo ? "bg-primary text-primary-foreground" : ""
              }`}
            >
              {t(`inventory.expiring.days${plazo}`)}
            </button>
          ))}

          {/* El archivo baja lo MISMO que la pantalla muestra: el plazo
              elegido viaja con él. Exportar siempre los 30 días por defecto
              le daría a quien filtró a 7 un Excel con cosas que no pidió, sin
              forma de saber por qué. */}
          <Button
            variant="outline"
            size="sm"
            disabled={exportando}
            onClick={async () => {
              // `try/finally` y no `.finally()` encadenado: si la promesa
              // rechaza, un `void promesa.finally()` deja un rechazo SIN
              // MANEJAR —CI lo cazó como «unhandled error»— y, peor, la
              // persona se queda esperando un archivo que nunca va a llegar.
              setErrorExport(null);
              setExportando(true);
              try {
                await downloadExpiring(consulta);
              } catch {
                setErrorExport(t("reports.hub.downloadFailed"));
              } finally {
                setExportando(false);
              }
            }}
          >
            <Download className="size-4" aria-hidden="true" />
            {t("reports.table.export")}
          </Button>
        </div>
      </header>

      {canFilterByWarehouse && (
        <div className="flex flex-col gap-2 text-sm sm:flex-row sm:items-end sm:gap-4">
          <div className="flex w-full flex-col gap-1 sm:w-64">
            <label htmlFor="expiring-warehouse" className="text-muted-foreground">
              {t("inventory.warehouse.label")}
            </label>
            <WarehouseSelect
              id="expiring-warehouse"
              scoped
              allowAll
              disabled={writeOff.isPending}
              value={warehouseId}
              onChange={(id) => applyFilter(() => setWarehouseId(id === "" ? null : id))}
            />
          </div>
          {mustChooseBranch && branches !== undefined && (
            <p className="flex items-center gap-2 font-medium sm:min-h-9">
              <Info className="size-4 shrink-0 text-primary" aria-hidden="true" />
              {t("inventory.expiring.chooseBranch")}
            </p>
          )}
        </div>
      )}

      {errorExport !== null && (
        <p role="alert" className="text-destructive text-sm">
          {errorExport}
        </p>
      )}

      {/* El rechazo vuelve a leer la lista: si ya no queda nada que elegir, la
          barra se va, y el motivo no puede irse con ella. */}
      {writeOff.error !== null && selectable.length === 0 && (
        <p role="alert" className="text-destructive text-sm">
          {writeOff.error.message}
        </p>
      )}

      {isPending ? (
        <TableSkeleton columns={resumen !== null ? 6 : 5} />
      ) : (data?.length ?? 0) === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t(soloVencidos ? "inventory.expiring.emptyExpired" : "inventory.expiring.empty")}
        </p>
      ) : (
        <>
          {resumen !== null && total !== null && (
            <p className="text-sm">
              <span className="font-semibold tabular-nums">
                {soloVencidos
                  ? t("inventory.expiring.valueTotalExpired", { amount: total })
                  : t("inventory.expiring.valueTotal", { amount: total, days: filtro })}
              </span>
              {resumen.uncostedProducts > 0 && (
                <span className="text-muted-foreground">
                  {" · "}
                  {t("inventory.expiring.valueUncosted", { count: resumen.uncostedProducts })}
                </span>
              )}
            </p>
          )}
          <ScrollableTable>
            <table className="w-full text-sm">
              <thead>
                <tr className={`border-b ${TABLE_HEAD_ROW}`}>
                  {selectable.length > 0 && (
                    <th className="w-8 px-2 py-2">
                      <Checkbox
                        className={TOUCH_CHECKBOX}
                        aria-label={t("inventory.expiring.selectAll")}
                        disabled={writeOff.isPending}
                        checked={selection.length === selectable.length}
                        onCheckedChange={(checked) =>
                          select(new Set(checked === true ? selectable.map(rowKey) : []))
                        }
                      />
                    </th>
                  )}
                  <th className="px-2 py-2 font-medium">{t("inventory.expiring.product")}</th>
                  <th className="px-2 py-2 font-medium">{t("inventory.expiring.lot")}</th>
                  <th className="px-2 py-2 font-medium">{t("inventory.expiring.expiresAt")}</th>
                  <th className="px-2 py-2 font-medium">{t("inventory.expiring.warehouse")}</th>
                  <th className="px-2 py-2 font-medium">{t("inventory.expiring.quantity")}</th>
                  {resumen !== null && (
                    <th className="px-2 py-2 text-right font-medium">
                      {t("inventory.expiring.value")}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {(data ?? []).map((row) => (
                  <Fila
                    key={rowKey(row)}
                    row={row}
                    selection={
                      selectable.length === 0
                        ? undefined
                        : {
                            checked: selectedKeys.has(rowKey(row)),
                            disabled: writeOff.isPending,
                            onChange: (checked) => toggle(row, checked),
                          }
                    }
                    valor={
                      resumen === null ? undefined : row.value == null ? "—" : dinero(row.value)
                    }
                  />
                ))}
              </tbody>
            </table>
          </ScrollableTable>
          {selectable.length > 0 && (
            <ExpiredExitBar
              lotCount={selection.length}
              warehouseName={severalWarehouses ? (branch?.name ?? null) : null}
              value={has("reports:read") ? summarizeExpiringValue(selection) : null}
              busy={writeOff.isPending}
              error={writeOff.error?.message ?? null}
              onSubmit={submit}
            />
          )}
        </>
      )}
    </section>
  );
}

function ExitLink({ exit }: { exit: { id: string; folio: string } }) {
  return (
    <Link
      to="/movements/documents/$documentId"
      params={{ documentId: exit.id }}
      className="font-medium underline underline-offset-2"
    >
      {exit.folio}
    </Link>
  );
}

/**
 * `valor` llega ya escrito: `undefined` es «esta pantalla no tiene columna de
 * valor» (sin `reports:read` o con un API anterior), y «—» es una fila sin
 * costo. Una fila sin costo no es un $0.00.
 *
 * `selection` en `undefined` es «esta tabla no tiene columna de casillas».
 */
function Fila({
  row,
  valor,
  selection,
}: {
  row: ExpiringRow;
  valor?: string;
  selection?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void };
}) {
  const { t, i18n } = useTranslation();
  const place =
    row.location === "" ? row.warehouse.name : `${row.warehouse.name} · ${row.location}`;

  return (
    <tr
      className={`border-b last:border-0 ${TABLE_ROW_HOVER} ${row.expired ? "bg-destructive/5" : ""}`}
    >
      {selection !== undefined && (
        <td className="w-8 px-2 py-2">
          {canWriteOff(row) && (
            <Checkbox
              className={TOUCH_CHECKBOX}
              aria-label={t("inventory.expiring.selectOne", {
                lot: row.lot.lotCode,
                name: row.name,
                place,
              })}
              disabled={selection.disabled}
              checked={selection.checked}
              onCheckedChange={(checked) => selection.onChange(checked === true)}
            />
          )}
        </td>
      )}
      <td className={`px-2 py-2 ${ITEM_NAME_CELL}`}>
        <span className="font-mono">{row.sku}</span>
        <span className="ml-2 text-muted-foreground">{row.name}</span>
        {row.draft && (
          <p className="text-xs">
            {t("inventory.expiring.inDraft")} <ExitLink exit={row.draft} />
          </p>
        )}
      </td>
      <td className="px-2 py-2">
        {row.lot.lotCode}
        {row.location !== "" && (
          <span className="ml-2 text-muted-foreground text-xs">{row.location}</span>
        )}
      </td>
      <td className="px-2 py-2">
        {formatCalendarDate(row.lot.expiresAt, resolveUiLocale(i18n))}
        <span
          className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
            row.expired ? "bg-destructive/15 text-destructive" : "bg-muted"
          }`}
        >
          {row.expired
            ? t("inventory.expiring.expired")
            : t("inventory.expiring.daysLeft", { count: row.daysLeft })}
        </span>
      </td>
      <td className="px-2 py-2">{row.warehouse.name}</td>
      <td className="px-2 py-2">{row.quantity}</td>
      {valor !== undefined && <td className="px-2 py-2 text-right tabular-nums">{valor}</td>}
    </tr>
  );
}
