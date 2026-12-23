import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LoginResponse, PasskeySetupRequired } from "@/lib/auth/api";
import { usePasskeySetupSignIn } from "@/lib/auth/passkey-hooks";
import { cancelPasskeyPrompt, canRetryPasskeyStep, passkeyErrorMessage } from "@/lib/auth/passkeys";

/** Lo que pinta `PasskeySetup`: el alta y, después, los códigos de respaldo. */
export interface PasskeySetupView {
  email: string;
  /** Ya la registró: se le enseñan los códigos antes de pasar al panel. */
  recoveryCodes: string[] | null;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onDone: () => void;
  onBack: () => void;
}

/**
 * F10-PASSKEY-03 — la contraseña está bien, pero su administrador le exige una
 * passkey y no tiene: la registra aquí y con eso entra.
 *
 * A diferencia de `useSecondStep`, el cuadro del navegador no se abre solo: antes
 * hay que explicarle qué le están pidiendo y que le ponga nombre.
 */
export function usePasskeySetup({
  onSignedIn,
  onRestart,
}: {
  onSignedIn: (session: LoginResponse) => void;
  /** Se vuelve a la contraseña; con mensaje si este intento ya no se puede terminar. */
  onRestart: (message: string | null) => void;
}): { view: PasskeySetupView | null; start: (step: PasskeySetupRequired, email: string) => void } {
  const { t } = useTranslation();
  const setup = usePasskeySetupSignIn();
  const [pending, setPending] = useState<{ step: PasskeySetupRequired; email: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const leave = (message: string | null) => {
    setPending(null);
    onRestart(message);
  };

  const submit = (step: PasskeySetupRequired, name: string) => {
    setError(null);
    setup.mutate(
      { step, name },
      {
        onError: (failure) => {
          const message = passkeyErrorMessage(t, failure);
          if (canRetryPasskeyStep(failure)) {
            setError(message);
          } else {
            leave(message);
          }
        },
      },
    );
  };

  const signedIn = setup.data;

  return {
    start: (step, email) => {
      setup.reset();
      setError(null);
      setPending({ step, email });
    },
    view: pending && {
      email: pending.email,
      recoveryCodes: signedIn ? signedIn.recoveryCodes : null,
      busy: setup.isPending,
      error,
      onSubmit: (name) => submit(pending.step, name),
      onDone: () => signedIn && onSignedIn(signedIn),
      onBack: () => {
        // `reset` primero: sin él, el cuadro cancelado avisaría de su propio cierre.
        setup.reset();
        cancelPasskeyPrompt();
        leave(null);
      },
    },
  };
}
