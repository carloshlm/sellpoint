import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthCard } from "@/components/auth/auth-card";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import type { SecondStepView } from "@/lib/auth/use-second-step";

/** F10-PASSKEY — la pantalla del segundo paso. La lógica vive en `useSecondStep`. */
export function SecondStep({
  email,
  usingCode,
  busy,
  error,
  onUsePasskey,
  onUseCode,
  onSubmitCode,
  onBack,
}: SecondStepView) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");

  return (
    <AuthCard
      title={t("auth.secondStep.title")}
      description={t(usingCode ? "auth.secondStep.codeBody" : "auth.secondStep.passkeyBody", {
        email,
      })}
      footer={<p>{t("auth.secondStep.lost")}</p>}
    >
      {error && (
        <p
          role="alert"
          data-testid="second-step-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {usingCode ? (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitCode(code);
          }}
        >
          <TextField
            label={t("auth.secondStep.codeLabel")}
            hint={t("auth.secondStep.codeHint")}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={64}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button type="submit" size="lg" disabled={busy || code.trim() === ""}>
            {busy ? t("common.form.submitting") : t("auth.secondStep.submitCode")}
          </Button>
        </form>
      ) : (
        <Button type="button" size="lg" disabled={busy} onClick={onUsePasskey}>
          {busy ? t("auth.secondStep.waiting") : t("auth.secondStep.usePasskey")}
        </Button>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          type="button"
          variant="link"
          className="px-0"
          onClick={usingCode ? onUsePasskey : onUseCode}
        >
          {t(usingCode ? "auth.secondStep.usePasskey" : "auth.secondStep.useCode")}
        </Button>
        <Button type="button" variant="link" className="px-0" onClick={onBack}>
          {t("auth.secondStep.back")}
        </Button>
      </div>
    </AuthCard>
  );
}
