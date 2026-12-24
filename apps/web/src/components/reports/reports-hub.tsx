import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { usePermissions } from "@/lib/auth/permissions";
import {
  downloadCatalogReport,
  downloadUsersReport,
  downloadWarehousesReport,
} from "@/lib/reports/api";
import { REPORT_SECTIONS, type ReportCard } from "@/lib/reports/report-cards";

/** Qué baja cada tarjeta que descarga sin moverse, por su clave. */
const DOWNLOADS: Record<string, () => Promise<void>> = {
  products: downloadCatalogReport,
  users: downloadUsersReport,
  warehouses: downloadWarehousesReport,
};

/**
 * F5-HUB-02 — el hub de Reportes.
 *
 * Las tarjetas tienen TRES comportamientos, y la diferencia no es cosmética:
 *
 *  · **Pantalla propia** (stock, ventas): consultas con filtros que no existen
 *    en ningún otro lado.
 *  · **Export directo** (catálogo, usuarios, almacenes): descargan sin
 *    navegar. Una pantalla intermedia sería una copia del listado que la
 *    persona ya tiene en Sistema o en Catálogo.
 *  · **Herencia de F3** (kardex, vencimientos, tránsito): enlazan a su
 *    pantalla, que ya existe y ya sabe filtrar. Construir una nueva acá sería
 *    mantener dos que dicen lo mismo.
 */
export function ReportsHub() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const [bajando, setBajando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Una sección sin tarjetas visibles por permisos no se muestra: un título
  // con nada debajo se lee como un error.
  const secciones = REPORT_SECTIONS.map((seccion) => ({
    ...seccion,
    cards: seccion.cards.filter((tarjeta) => has(tarjeta.permission)),
  })).filter((seccion) => seccion.cards.length > 0);

  async function descargar(tarjeta: ReportCard) {
    const bajar = DOWNLOADS[tarjeta.key];
    if (bajar === undefined) {
      return;
    }
    setError(null);
    setBajando(tarjeta.key);
    try {
      await bajar();
    } catch {
      // El fallo se DICE. Una descarga que no ocurre y no avisa deja a la
      // persona esperando un archivo que nunca va a llegar.
      setError(t("reports.hub.downloadFailed"));
    } finally {
      setBajando(null);
    }
  }

  const CLASES =
    "flex h-full w-full items-start gap-3 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";

  return (
    <section className="flex flex-col gap-6" data-testid="reports-hub">
      <h1 className="font-semibold text-xl">{t("reports.hub.title")}</h1>

      {error !== null && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      {secciones.map((seccion) => (
        <section
          key={seccion.key}
          aria-labelledby={`reports-hub-${seccion.key}`}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <h2 id={`reports-hub-${seccion.key}`} className="font-medium text-base">
              {t(`reports.hub.sections.${seccion.key}.title`)}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t(`reports.hub.sections.${seccion.key}.help`)}
            </p>
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {seccion.cards.map((tarjeta) => {
              const Icono = tarjeta.icon;
              const titulo = t(`reports.hub.${tarjeta.key}.title`);
              const detalle = t(`reports.hub.${tarjeta.key}.detail`);
              const contenido = (
                <>
                  <Icono
                    className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="flex flex-col gap-1">
                    <span className="font-medium text-sm">{titulo}</span>
                    <span className="text-muted-foreground text-xs">{detalle}</span>
                  </span>
                </>
              );

              return (
                <li key={tarjeta.key}>
                  {tarjeta.to === undefined ? (
                    // BOTÓN y no enlace: no navega a ningún lado, descarga. Un
                    // `<a>` que no lleva a una URL miente al lector de pantalla y
                    // rompe el «abrir en pestaña nueva».
                    <button
                      type="button"
                      aria-label={titulo}
                      className={CLASES}
                      disabled={bajando !== null}
                      onClick={() => void descargar(tarjeta)}
                    >
                      {contenido}
                      {bajando === tarjeta.key && (
                        <span className="ml-auto text-muted-foreground text-xs">
                          {t("common.form.loading")}
                        </span>
                      )}
                    </button>
                  ) : (
                    <Link to={tarjeta.to} aria-label={titulo} className={CLASES}>
                      {contenido}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </section>
  );
}
