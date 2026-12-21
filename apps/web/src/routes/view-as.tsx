import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SessionLoading } from "@/components/auth/session-loading";
import { ViewAsEnded } from "@/components/auth/view-as-ended";
import { readTokenFromUrl } from "@/lib/auth/token-from-url";
import { startViewAs, viewAsToken } from "@/lib/auth/view-as";

export const Route = createFileRoute("/view-as")({
  component: ViewAsPage,
});

/**
 * La puerta de «Ver como» (2026-12-20). La abre el backoffice en otra pestaña
 * con el token en el fragmento de la dirección (`#token=…`), que no viaja al
 * servidor. Se guarda para esta pestaña y se carga la aplicación ENTERA de
 * nuevo: el carrito y el borrador de la carga rápida eligen dónde guardarse al
 * arrancar, y aquí arrancaron como los del operador.
 */
function ViewAsPage() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const token = readTokenFromUrl();
    if (token) {
      startViewAs(token);
    }
    if (viewAsToken() === null) {
      setFailed(true);
      return;
    }
    window.location.replace("/");
  }, []);

  return failed ? <ViewAsEnded /> : <SessionLoading />;
}
