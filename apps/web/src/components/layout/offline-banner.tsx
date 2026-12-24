import { useTranslation } from "react-i18next";
import { PriceCheckLink } from "@/components/offline/price-check-link";
import { usePermissions } from "@/lib/auth/permissions";
import { useOnline } from "@/lib/offline/use-online";

/**
 * F4-PWA-01 — el aviso de sin conexión.
 *
 * ── Por qué existe, y qué dice exactamente ──────────────────────────────
 *
 * La app abre sin red porque el service worker guarda el cascarón. Eso es
 * bueno y es peligroso a la vez: el cajero ve la pantalla de venta completa,
 * teclea un producto, y no pasa nada. Sin este aviso, la conclusión es «el
 * sistema se trabó».
 *
 * Por eso el texto no dice «sin conexión» a secas: dice **qué no se puede
 * hacer**. Un aviso que solo informa un estado obliga al usuario a deducir sus
 * consecuencias, y en un mostrador con gente esperando nadie deduce nada.
 *
 * ── Y por qué la venta NO funciona offline (decisión de F4) ─────────────
 *
 * Vender sin poder validar stock es regalar inventario: dos cajeros offline
 * venderían la misma última caja, y al volver la red el sistema tendría que
 * elegir a cuál de los dos clientes decepcionar. El día que haga falta, eso se
 * resuelve con reserva de stock y cola de sincronización — no escondiendo el
 * problema.
 *
 * Lo que sí se puede (F10-OFFLINE) es consultar precios y ubicación en la copia
 * del equipo, y se ofrece aquí a quien vende en caja, que es quien la tiene.
 */
export function OfflineBanner() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const online = useOnline();

  if (online) {
    return null;
  }

  return (
    <div
      role="alert"
      data-testid="offline-banner"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 bg-destructive px-4 py-2 text-center font-medium text-destructive-foreground text-sm"
    >
      <p>{t("common.layout.offline")}</p>
      {has("pos:sell") && (
        // Con los colores de la página y no los de un botón secundario: en el
        // tema oscuro ese es translúcido y sobre el rojo no se lee.
        <PriceCheckLink
          size="sm"
          className="bg-background text-foreground hover:bg-background/80"
        />
      )}
    </div>
  );
}
