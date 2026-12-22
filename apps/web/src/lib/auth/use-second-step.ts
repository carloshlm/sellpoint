import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LoginResponse, PasskeyRequired } from "@/lib/auth/api";
import { usePasskeySignIn, useRecoveryCodeSignIn } from "@/lib/auth/passkey-hooks";
import {
  cancelPasskeyPrompt,
  type PasskeyError,
  PasskeyPromptError,
  passkeyErrorMessage,
} from "@/lib/auth/passkeys";

/** Lo que pinta `SecondStep`. */
export interface SecondStepView {
  /** De quién es la passkey que se pide: en una caja compartida hay varias guardadas. */
  email: string;
  usingCode: boolean;
  busy: boolean;
  error: string | null;
  onUsePasskey: () => void;
  onUseCode: () => void;
  onSubmitCode: (code: string) => void;
  onBack: () => void;
}

/** Sin respuesta del servidor, passkey o código equivocados, o demasiados intentos. */
const RETRYABLE_STATUS = [0, 401, 429];

/**
 * F10-PASSKEY — lo que falta después de la contraseña.
 *
 * El cuadro del navegador se abre desde el mismo clic en «Entrar», no desde un
 * efecto al montar la pantalla: Safari exige que venga de una acción de la
 * persona, y un efecto se correría dos veces en desarrollo.
 */
export function useSecondStep({
  onSignedIn,
  onRestart,
}: {
  onSignedIn: (session: LoginResponse) => void;
  /** Se vuelve a la contraseña; con mensaje si este intento ya no se puede terminar. */
  onRestart: (message: string | null) => void;
}): { view: SecondStepView | null; start: (step: PasskeyRequired, email: string) => void } {
  const { t } = useTranslation();
  const passkey = usePasskeySignIn();
  const recovery = useRecoveryCodeSignIn();
  const [pending, setPending] = useState<{ step: PasskeyRequired; email: string } | null>(null);
  const [usingCode, setUsingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = (message: string | null) => {
    setPending(null);
    onRestart(message);
  };

  const callbacks = {
    onSuccess: onSignedIn,
    onError: (failure: PasskeyError) => {
      const message = passkeyErrorMessage(t, failure);
      // El reto venció, o suspendieron la cuenta o el negocio entre los dos
      // pasos: repetir aquí no sirve, hay que empezar por la contraseña.
      if (failure instanceof PasskeyPromptError || RETRYABLE_STATUS.includes(failure.statusCode)) {
        setError(message);
      } else {
        leave(message);
      }
    },
  };

  const askPasskey = (step: PasskeyRequired) => {
    setError(null);
    setUsingCode(false);
    passkey.mutate(step, callbacks);
  };

  // `reset` primero: sin él, el cuadro cancelado avisaría de su propio cierre.
  const dismissPrompt = () => {
    passkey.reset();
    cancelPasskeyPrompt();
    setError(null);
  };

  return {
    start: (step, email) => {
      setPending({ step, email });
      askPasskey(step);
    },
    view: pending && {
      email: pending.email,
      usingCode,
      busy: usingCode ? recovery.isPending : passkey.isPending,
      error,
      onUsePasskey: () => askPasskey(pending.step),
      onUseCode: () => {
        dismissPrompt();
        setUsingCode(true);
      },
      onSubmitCode: (code) => {
        setError(null);
        recovery.mutate({ challengeToken: pending.step.challengeToken, code }, callbacks);
      },
      onBack: () => {
        dismissPrompt();
        leave(null);
      },
    },
  };
}
