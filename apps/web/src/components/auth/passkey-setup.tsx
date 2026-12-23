import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthCard } from "@/components/auth/auth-card";
import { PasskeyNameField, SharedComputerNote } from "@/components/profile/passkey-fields";
import { RecoveryCodes } from "@/components/profile/recovery-codes";
import { Button } from "@/components/ui/button";
import type { PasskeySetupView } from "@/lib/auth/use-passkey-setup";

/** F10-PASSKEY-03 — registrar la passkey para poder entrar. La lógica vive en `usePasskeySetup`. */
export function PasskeySetup({
  email,
  recoveryCodes,
  busy,
  error,
  onSubmit,
  onDone,
  onBack,
}: PasskeySetupView) {
  const { t } = useTranslation();
  const [name, setName] = useState("");

  if (recoveryCodes) {
    return (
      <AuthCard title={t("auth.passkeys.codes.title")}>
        <RecoveryCodes codes={recoveryCodes} email={email} onDone={onDone} />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t("auth.passkeySetup.title")}
      description={t("auth.passkeySetup.body", { email })}
      footer={<p>{t("auth.passkeySetup.help")}</p>}
    >
      {error && (
        <p
          role="alert"
          data-testid="passkey-setup-error"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <SharedComputerNote />
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(name.trim());
        }}
      >
        <PasskeyNameField value={name} onChange={setName} />
        <Button type="submit" size="lg" disabled={busy || name.trim() === ""}>
          {busy ? t("auth.passkeySetup.waiting") : t("auth.passkeySetup.submit")}
        </Button>
      </form>
      <Button type="button" variant="link" className="self-end px-0" onClick={onBack}>
        {t("auth.passkeySetup.back")}
      </Button>
    </AuthCard>
  );
}
