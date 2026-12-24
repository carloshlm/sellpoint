import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAdminTenantScope } from "@/lib/admin/scope";

/**
 * El título de un reporte con «Volver a Reportes» a su lado (Carlos,
 * 2026-11-02: «agrega un link para regresar a la pantalla donde están todos
 * los reportes»). Es el mismo patrón que «Volver a la lista» en Productos.
 *
 * `parent` es para el reporte que es detalle de otro y no tiene tarjeta en
 * Reportes: regresa a ese otro, que es de donde se llega (2026-12-24).
 *
 * Desde el expediente del backoffice el enlace no va: ahí estos componentes
 * viven en una pestaña y `/reports` sería la app propia del admin, no el hub
 * del negocio que mira.
 */
export function ReportHeading({
  title,
  parent,
}: {
  title: string;
  parent?: { to: "/reports/margins"; title: string };
}) {
  const { t } = useTranslation();
  const { tenantId: negocioAjeno } = useAdminTenantScope();

  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="font-semibold text-xl">{title}</h1>
      {negocioAjeno === null && (
        <Button asChild variant="outline">
          {parent === undefined ? (
            <Link to="/reports">{t("reports.hub.back")}</Link>
          ) : (
            <Link to={parent.to}>{t("reports.hub.backTo", { report: parent.title })}</Link>
          )}
        </Button>
      )}
    </header>
  );
}
