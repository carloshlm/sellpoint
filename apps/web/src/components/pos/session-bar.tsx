import type * as React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WarehouseTag } from "@/components/common/warehouse-tag";
import { Button } from "@/components/ui/button";
import { formatBusinessTime } from "@/lib/inventory/format-date";
import type { CashboxSession } from "@/lib/pos/api";
import { cn } from "@/lib/utils";
import { useHasMultipleWarehouses } from "@/lib/warehouses/branches";
import { useAuthStore } from "@/stores/auth.store";
import { CashMovementDialog } from "./cash-movement-dialog";

/**
 * Un dato de la barra, con su separador DELANTE.
 *
 * F10-MANFIX-16: con los «·» sueltos entre los datos, al partirse la línea en
 * el celular uno quedaba colgando al final del renglón, junto a la sucursal.
 * Pegado al dato que sigue, un separador nunca termina un renglón; y el que
 * EMPIEZA uno cae en la franja que la barra recorre a la izquierda (`-ml-7`)
 * y esconde (`overflow-hidden`). El `w-7` es lo que medían los dos huecos y el
 * punto de antes, así que en una pantalla ancha la barra se ve igual.
 */
function Dato({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span className="flex items-center">
      <span aria-hidden className="w-7 text-center">
        ·
      </span>
      <span className={className} {...props} />
    </span>
  );
}

/**
 * La barra del POS: **desde qué almacén se está vendiendo**.
 *
 * Cierra la deuda de F3-HOME-05 sobre VISTAS §9.1. No es decoración: el
 * vendedor tiene que saber de dónde está descontando. Un cajero que rota entre
 * sucursales y no ve cuál abrió puede vender media mañana contra el inventario
 * equivocado, y el error solo aparece al cuadrar.
 *
 * F10-CASHMOV-04: a la derecha, «Efectivo» abre las entradas y los retiros
 * del turno. Va en la barra porque la barra está en la venta y en el cierre:
 * el cajero registra el retiro sin salir de la venta, y quien descubre al
 * contar que olvidó uno lo registra ahí mismo y ve el esperado corregido.
 */
export function SessionBar({ session }: { session: CashboxSession }) {
  const { t, i18n } = useTranslation();
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const [efectivo, setEfectivo] = useState(false);
  // F10-MANFIX-16: el formato de hora de la app, el mismo del panel del
  // vendedor y del reporte de cierres de turno.
  const desde = formatBusinessTime(session.openedAt, i18n.language, timeZone);
  const variasSucursales = useHasMultipleWarehouses();

  const efectivoBoton = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      // `-my-1`: el botón no engorda la barra, que mide lo mismo que antes.
      className={cn("-my-1 shrink-0", variasSucursales && "ml-auto")}
      onClick={() => setEfectivo(true)}
    >
      {t("pos.cashMovement.open")}
    </Button>
  );
  const dialogo = efectivo && <CashMovementDialog onClose={() => setEfectivo(false)} />;

  // F10-BRANCHTAG — con varias sucursales, el nombre va en la etiqueta de todas
  // las pantallas. En angosto (lo decide el ancho de la BARRA, no el de la
  // pantalla) tiene su propio renglón, debajo de «Punto de venta» y «Efectivo»:
  // al lado del botón, «· no es tu sucursal» se cortaba.
  if (variasSucursales) {
    const renglonPropio = "@2xl:order-none order-1 @2xl:basis-auto basis-full";
    return (
      <div className="@container">
        <div
          data-testid="session-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-input px-3 py-2 text-sm"
        >
          <span className="font-medium">🛒 {t("pos.title")}</span>
          <div data-testid="session-warehouse" className={cn("min-w-0", renglonPropio)}>
            <WarehouseTag warehouse={session.warehouse} />
          </div>
          <span className={cn("text-muted-foreground", renglonPropio)}>
            {t("pos.session.openSince", { time: desde })}
          </span>
          {efectivoBoton}
          {dialogo}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="session-bar"
      className="flex items-center gap-2 rounded-md border border-input px-3 py-2 text-sm"
    >
      {/* El recorte va en su propia caja, sin padding: en la de afuera, la
          franja escondida caería en parte sobre el padding, que sí se ve. */}
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="-ml-7 flex flex-wrap items-center gap-y-1">
          <Dato className="font-medium">🛒 {t("pos.title")}</Dato>
          <Dato data-testid="session-warehouse" className="font-medium">
            {session.warehouse.name}
          </Dato>
          <Dato className="text-muted-foreground">
            {t("pos.session.openSince", { time: desde })}
          </Dato>
        </div>
      </div>
      {efectivoBoton}
      {dialogo}
    </div>
  );
}
