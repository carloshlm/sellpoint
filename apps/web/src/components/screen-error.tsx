import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/**
 * F10-SCREENERR — la pantalla que sale cuando otra no se puede mostrar. Sin
 * ella, el enrutador pone la suya de fábrica («Something went wrong! Show
 * Error»): en inglés y sin nada que hacer (la reportó un cliente, 2026-12-25).
 *
 * Recargar es la salida que casi siempre sirve: lo más común es una pestaña
 * abierta desde antes de una actualización. El detalle va a la vista, y no
 * detrás de un botón, porque el cliente manda una FOTO: con él se sabe la
 * causa sin pedirle otra.
 */
export function ScreenError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const detail = error instanceof Error ? error.message : "";

  return (
    <main
      role="alert"
      data-testid="error-fallback"
      className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <h1 className="font-medium text-lg">{t("common.screenError.title")}</h1>
      <p className="max-w-md text-muted-foreground text-sm">{t("common.screenError.body")}</p>
      <Button type="button" onClick={() => window.location.reload()}>
        {t("common.screenError.reload")}
      </Button>
      {detail !== "" && (
        <p className="max-w-md break-words text-muted-foreground text-xs">
          {t("common.screenError.detail", { detail })}
        </p>
      )}
    </main>
  );
}
