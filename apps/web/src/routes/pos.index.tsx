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
/** La ruta de regreso más larga que se acepta: una real mide ~60. */
const BACK_MAX = 200;
/** El nombre del regreso más largo: el de una mesa, que mide hasta 40. */
const BACK_LABEL_MAX = 40;
/** Lo que se cobra, además del regreso: «Cuenta 12 de 12 · » más un nombre de 40 cabe. */
const BACK_NOTE_MAX = 80;

interface PosSearch {
  folio?: string | undefined;
  /** Cargar la cotización sola y abrir el cobro (cobro directo, 2026-11-28). */
  charge?: boolean | undefined;
  /** La ruta INTERNA a la que «Volver» regresa después de cobrar. */
  back?: string | undefined;
  /** Cómo se nombra ese regreso: «Volver a Mesa 2». */
  backLabel?: string | undefined;
  /** F10-RESTO-CUENTAS — qué se cobra: «Cobrando: Mesa 2 · Cuenta 2 de 4». */
  backNote?: string | undefined;
}

/**
 * `charge` es un sí: el router lee `charge=1` como número, `charge=true` como
 * booleano y `charge="1"` como texto. Cualquier otra cosa es un no.
 */
function isYes(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/**
 * Solo una ruta de ESTA app: empieza con `/` pero no con `//` (sería otro
 * sitio), sin `://` ni `\` (el navegador trata `/\otro.sitio` como `//`) y
 * sin caracteres de control (el navegador borra un tabulador y `/\t/otro`
 * queda en `//otro`). Es la dirección de un botón que se pinta con lo que
 * escribió cualquiera: lo que no pase, se descarta y no hay «Volver».
 */
function internalPath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > BACK_MAX) {
    return undefined;
  }
  const control = [...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
  const segura =
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("://") &&
    !value.includes("\\") &&
    !control;
  return segura ? value : undefined;
}

function shortText(value: unknown, max: number): string | undefined {
  const texto = typeof value === "string" ? value.trim() : "";
  return texto !== "" && texto.length <= max ? texto : undefined;
}

/**
 * F9-RESTO-26 — `?folio=` abre esa cotización en la caja. `validateSearch` es
 * la aduana: lo que venga en la URL es texto que escribió cualquiera, así que
 * solo pasa un texto con algo escrito y de un largo razonable. Un folio que no
 * existe no se filtra aquí: lo dice el panel con el mensaje del API, igual que
 * si se hubiera tecleado.
 *
 * Cobro directo (2026-11-28) — `charge`, `back` y `backLabel` (los arma
 * `posFolioLink`) pasan por la misma aduana: un sí, una ruta interna y un
 * nombre corto. `backNote` (F10-RESTO-CUENTAS), un texto de hasta 80.
 *
 * El rechazado se devuelve como `undefined` y no se omite: el router mezcla la
 * búsqueda cruda de la URL con lo validado, y omitirlo dejaba pasar `"  "`.
 */
function validatePosSearch(search: Record<string, unknown>): PosSearch {
  return {
    folio: shortText(search.folio, FOLIO_MAX),
    charge: isYes(search.charge) ? true : undefined,
    back: internalPath(search.back),
    backLabel: shortText(search.backLabel, BACK_LABEL_MAX),
    backNote: shortText(search.backNote, BACK_NOTE_MAX),
  };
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
 *
 * Cobro directo (2026-11-28) — con `charge`, la venta carga la cotización sola
 * y abre el cobro; `charge`, `back`, `backLabel` y `backNote` esperan al turno
 * y salen de la URL junto con el folio. El regreso lo recuerda la venta.
 */
function PosContent() {
  const { t } = useTranslation();
  const { data, isPending } = useSession();
  const { folio, charge, back, backLabel, backNote } = Route.useSearch();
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
        {...(charge === true && { charge })}
        {...(back !== undefined && { back })}
        {...(backLabel !== undefined && { backLabel })}
        {...(backNote !== undefined && { backNote })}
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
