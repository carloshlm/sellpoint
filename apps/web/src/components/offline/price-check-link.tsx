import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isViewAsTab } from "@/lib/auth/view-as";

/**
 * F10-OFFLINE-04 — «Consultar precios», donde algo falló por falta de conexión.
 *
 * Navega sin recargar: el token vive en memoria y, sin red, recargar perdería
 * una sesión que al volver la red sigue sirviendo. En «Ver como» no se ofrece:
 * esa pestaña no guarda precios.
 */
export function PriceCheckLink(
  props: Pick<React.ComponentProps<typeof Button>, "variant" | "size" | "className">,
) {
  const { t } = useTranslation();
  if (isViewAsTab()) return null;
  return (
    <Button asChild {...props}>
      <Link to="/price-check">{t("offline.open")}</Link>
    </Button>
  );
}
