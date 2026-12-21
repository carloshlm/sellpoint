import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { forgetViewAs } from "@/lib/auth/view-as";

/**
 * El final de «Ver como»: a los 30 minutos, al salir o si el servidor la cortó.
 * NO es el inicio de sesión: la sesión del operador sigue viva en su pestaña, y
 * pedirle la contraseña aquí lo confundiría.
 */
export function ViewAsEnded() {
  const { t } = useTranslation();

  return (
    <div
      role="status"
      data-testid="view-as-ended"
      className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="font-medium text-lg">{t("common.viewAs.endedTitle")}</p>
      <p className="max-w-md text-muted-foreground text-sm">{t("common.viewAs.endedBody")}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={() => window.close()}>
          {t("common.viewAs.closeTab")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            forgetViewAs();
            // Carga entera, no navegación: la sesión y los borradores se leen al arrancar.
            window.location.replace("/admin/tenants");
          }}
        >
          {t("common.viewAs.backToBackoffice")}
        </Button>
      </div>
    </div>
  );
}
