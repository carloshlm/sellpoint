import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { AuthCard } from "@/components/auth/auth-card";
import { PasswordField } from "@/components/form/password-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";
import { useResetPassword } from "@/lib/auth/hooks";
import { type ResetPasswordFormValues, resetPasswordSchema } from "@/lib/auth/schemas";
import { readTokenFromUrl } from "@/lib/auth/token-from-url";

/**
 * D3 (#347): el token ya NO se lee de `validateSearch` — viaja por
 * `location.hash` (fallback a `?token=` para links viejos, A5 del design)
 * vía `readTokenFromUrl()`, el mismo helper que `/verify-email` y
 * `/accept-invitation`.
 */
export const Route = createFileRoute("/reset-password")({
  component: ResetPasswordPage,
});

/** Container F1-WEB-AUTH-07: token de la URL + password nueva → login. */
function ResetPasswordPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [token] = useState(() => readTokenFromUrl());
  const resetMutation = useResetPassword();
  const [apiError, setApiError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    mode: "onChange",
  });

  // Misma validación en vivo que el registro (política NIST compartida).
  const passwordValue = watch("password") ?? "";
  const passwordMet = passwordValue.length >= 12;

  if (!token) {
    return (
      <AuthCard title={t("auth.reset.invalidTitle")}>
        <p className="text-sm text-muted-foreground" data-testid="reset-invalid">
          {t("auth.reset.invalidBody")}
        </p>
        <Button asChild variant="outline">
          <Link to="/forgot-password">{t("auth.reset.requestNew")}</Link>
        </Button>
      </AuthCard>
    );
  }

  const onSubmit = handleSubmit(({ password }) => {
    setApiError(null);
    resetMutation.mutate(
      { token, password },
      {
        onSuccess: () => navigate({ to: "/login" }),
        onError: (error: ApiError) => {
          setApiError(error.statusCode === 0 ? t("common.errors.network") : error.message);
        },
      },
    );
  });

  return (
    <AuthCard title={t("auth.reset.title")} description={t("auth.reset.subtitle")}>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {apiError && (
          <p
            role="alert"
            data-testid="reset-api-error"
            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {apiError}
          </p>
        )}
        <PasswordField
          label={t("auth.reset.password")}
          autoComplete="new-password"
          hint={passwordMet ? t("auth.register.passwordOk") : t("auth.register.passwordHint")}
          hintMet={passwordMet}
          error={errors.password?.message ? t(errors.password.message) : undefined}
          maxLength={TEXT_LIMITS.password}
          {...register("password")}
        />
        <Button type="submit" size="lg" disabled={resetMutation.isPending}>
          {resetMutation.isPending ? t("common.form.submitting") : t("auth.reset.submit")}
        </Button>
      </form>
    </AuthCard>
  );
}
