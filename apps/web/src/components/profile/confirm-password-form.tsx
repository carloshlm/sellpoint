import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { useAuthStore } from "@/stores/auth.store";

interface ConfirmPasswordFormProps {
  /** Los campos propios de la acción, antes de la contraseña. */
  children?: ReactNode;
  submitLabel: string;
  destructive?: boolean;
  busy: boolean;
  /** Falta algo de lo que piden los `children`. */
  incomplete?: boolean;
  error: string | null;
  onSubmit: (currentPassword: string) => void;
  onCancel: () => void;
}

/**
 * F10-PASSKEY — un formulario que pide la contraseña otra vez antes de cambiar
 * cómo se entra a la cuenta. Misma receta que «Cambiar contraseña»: el correo va
 * oculto para el administrador de contraseñas, y la actual NO lleva ojo (el
 * navegador la rellena sola y con la sesión abierta cualquiera la leería).
 */
export function ConfirmPasswordForm({
  children,
  submitLabel,
  destructive = false,
  busy,
  incomplete = false,
  error,
  onSubmit,
  onCancel,
}: ConfirmPasswordFormProps) {
  const { t } = useTranslation();
  const email = useAuthStore((state) => state.user?.email ?? "");
  const [password, setPassword] = useState("");

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(password);
      }}
    >
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {children}
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      <TextField
        label={t("auth.passkeys.currentPassword")}
        type="password"
        autoComplete="current-password"
        className="sm:max-w-sm"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <DialogFooter>
        <Button
          type="submit"
          variant={destructive ? "destructive" : "default"}
          disabled={busy || incomplete || password === ""}
        >
          {busy ? t("common.form.submitting") : submitLabel}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </DialogFooter>
    </form>
  );
}
