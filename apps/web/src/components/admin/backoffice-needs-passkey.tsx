import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiError } from "@/lib/api";

/** F10-PASSKEY-04: quien pregunta sí administra la plataforma, pero entró solo con su contraseña. */
export const needsPasskey = (error: ApiError | null) => error?.code === "billing.passkey_required";

/**
 * En lugar de una pantalla del backoffice cuando el API pide la passkey. Con
 * una registrada nunca se llega aquí: ya se pidió al entrar.
 */
export function BackofficeNeedsPasskey() {
  const { t } = useTranslation();

  return (
    <Card data-testid="backoffice-needs-passkey" className="max-w-xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-5 shrink-0" aria-hidden="true" />
          <h1>{t("common.billing.admin.needsPasskey.title")}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-4">
        <p className="text-muted-foreground text-sm">
          {t("common.billing.admin.needsPasskey.body")}
        </p>
        <Button asChild>
          <Link to="/profile">{t("common.billing.admin.needsPasskey.action")}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
