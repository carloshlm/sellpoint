import { createFileRoute, Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { OpenSession } from "@/components/pos/open-session";
import { SaleScreen } from "@/components/pos/sale-screen";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/pos/hooks";

/** El folio más largo que se acepta en la dirección: un folio real mide ~10. */
const FOLIO_MAX = 64;

interface PosSearch {
  folio?: string | undefined;
}

/**
 * F9-RESTO-26 — `?folio=` abre esa cotización en la caja. `validateSearch` es
 * la aduana: lo que venga en la URL es texto que escribió cualquiera, así que
 * solo pasa un texto con algo escrito y de un largo razonable. Un folio que no
 * existe no se filtra aquí: lo dice el panel con el mensaje del API, igual que
 * si se hubiera tecleado.
 *
 * El rechazado se devuelve como `undefined` y no se omite: el router mezcla la
 * búsqueda cruda de la URL con lo validado, y omitirlo dejaba pasar `"  "`.
 */
function validatePosSearch(search: Record<string, unknown>): PosSearch {
  const folio = typeof search.folio === "string" ? search.folio.trim() : "";
  return { folio: folio !== "" && folio.length <= FOLIO_MAX ? folio : undefined };
}

/**
 * F4-CASHBOX-03 — la puerta del POS.
 *
 * Sin turno abierto **ofrece abrirlo** en vez de mostrar un carrito que no
 * podría cobrar: un botón COBRAR que siempre falla es peor que no tenerlo.
 * El carrito en sí llega en F4-UI-01.
 *
 * F9-RESTO-26 — si llega un folio en la dirección (`posFolioLink`), la venta
 * abre su confirmación. Sin turno, el folio espera en la URL mientras se abre:
 * la confirmación necesita el almacén del turno. Al cerrarla (cargada o no) se
 * quita de la URL, para que recargar no la vuelva a abrir.
 */
function PosContent() {
  const { t } = useTranslation();
  const { data, isPending } = useSession();
  const { folio } = Route.useSearch();
  const navigate = Route.useNavigate();

  if (isPending) {
    return <p role="status">{t("common.form.loading")}</p>;
  }

  const session = data?.session ?? null;
  if (session === null) {
    return <OpenSession {...(folio !== undefined && { pendingFolio: folio })} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <SaleScreen
        session={session}
        {...(folio !== undefined && { folio })}
        onFolioClosed={() => void navigate({ search: {}, replace: true })}
      />
      <div>
        <Button variant="outline" asChild>
          <Link to="/pos/close">{t("pos.session.close")}</Link>
        </Button>
      </div>
    </div>
  );
}

function PosRoute() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="pos:sell">
            <PosContent />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/pos/")({
  validateSearch: validatePosSearch,
  component: PosRoute,
});
