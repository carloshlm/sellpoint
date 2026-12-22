import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "@/components/form/text-field";
import { TEXT_LIMITS } from "@/components/form/text-limits";
import { ConfirmPasswordForm } from "@/components/profile/confirm-password-form";
import { PasskeyDetails } from "@/components/profile/passkey-details";
import { RecoveryCodes } from "@/components/profile/recovery-codes";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { SuccessNotice } from "@/components/ui/success-notice";
import {
  useAddPasskey,
  usePasskeys,
  useRemovePasskey,
  useRenamePasskey,
  useRenewRecoveryCodes,
} from "@/lib/auth/passkey-hooks";
import { type Passkey, passkeyErrorMessage } from "@/lib/auth/passkeys";

type Action =
  | { kind: "add" }
  | { kind: "rename"; passkey: Passkey }
  | { kind: "remove"; passkey: Passkey; isLast: boolean }
  | { kind: "renewCodes" }
  | { kind: "showCodes"; codes: string[] };

const DIALOG_TITLE: Record<Action["kind"], string> = {
  add: "auth.passkeys.add",
  rename: "auth.passkeys.renameDialog.title",
  remove: "auth.passkeys.removeDialog.title",
  renewCodes: "auth.passkeys.renewCodes",
  showCodes: "auth.passkeys.codes.title",
};

/** F10-PASSKEY — las passkeys de quien tiene la sesión abierta y sus códigos de respaldo. */
export function PasskeysCard() {
  const { t } = useTranslation();
  const { data, isPending, isError } = usePasskeys();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const open = (next: Action) => {
    setNotice(null);
    setAction(next);
  };
  const close = () => setAction(null);
  const finish = (message: string) => {
    setNotice(message);
    setAction(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("auth.passkeys.title")}</CardTitle>
        <CardDescription>{t("auth.passkeys.subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {/* Se espera a que cierre el diálogo de los códigos: el aviso se lleva el foco. */}
        {notice && action === null && (
          <SuccessNotice testId="passkeys-notice">{notice}</SuccessNotice>
        )}
        {isPending && (
          <p role="status" className="text-muted-foreground text-sm">
            {t("auth.passkeys.loading")}
          </p>
        )}
        {isError && (
          <p role="alert" className="text-destructive text-sm">
            {t("auth.passkeys.error")}
          </p>
        )}
        {data?.passkeys.length === 0 && (
          <p className="text-muted-foreground text-sm">{t("auth.passkeys.empty")}</p>
        )}
        {data && data.passkeys.length > 0 && (
          <>
            <ul className="flex flex-col gap-3" data-testid="passkeys">
              {data.passkeys.map((passkey) => (
                <li
                  key={passkey.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
                >
                  <PasskeyDetails passkey={passkey} />
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => open({ kind: "rename", passkey })}
                    >
                      {t("auth.passkeys.rename")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() =>
                        open({ kind: "remove", passkey, isLast: data.passkeys.length === 1 })
                      }
                    >
                      {t("auth.passkeys.remove")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="font-medium text-sm">
                  {t("auth.passkeys.codesLeft", { count: data.recoveryCodesLeft })}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t("auth.passkeys.codesHint")}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => open({ kind: "renewCodes" })}
              >
                {t("auth.passkeys.renewCodes")}
              </Button>
            </div>
          </>
        )}
        {data && (
          <div>
            <Button type="button" onClick={() => open({ kind: "add" })}>
              {t("auth.passkeys.add")}
            </Button>
          </div>
        )}
      </CardContent>

      {action && (
        <Dialog
          open
          title={t(DIALOG_TITLE[action.kind])}
          // Los códigos se ven una sola vez: un clic fuera no puede llevárselos.
          dismissible={action.kind !== "showCodes"}
          closeOnOutside={false}
          onClose={close}
        >
          {action.kind === "add" && (
            <AddPasskey
              onCancel={close}
              onAdded={(name, codes) => {
                if (codes) {
                  setNotice(t("auth.passkeys.addedFirst", { name }));
                  setAction({ kind: "showCodes", codes });
                } else {
                  finish(t("auth.passkeys.added", { name }));
                }
              }}
            />
          )}
          {action.kind === "rename" && (
            <RenamePasskey passkey={action.passkey} onCancel={close} onRenamed={close} />
          )}
          {action.kind === "remove" && (
            <RemovePasskey
              passkey={action.passkey}
              isLast={action.isLast}
              onCancel={close}
              onRemoved={() => finish(t("auth.passkeys.removed", { name: action.passkey.name }))}
            />
          )}
          {action.kind === "renewCodes" && (
            <RenewCodes
              onCancel={close}
              onRenewed={(codes) => setAction({ kind: "showCodes", codes })}
            />
          )}
          {action.kind === "showCodes" && <RecoveryCodes codes={action.codes} onDone={close} />}
        </Dialog>
      )}
    </Card>
  );
}

function AddPasskey({
  onCancel,
  onAdded,
}: {
  onCancel: () => void;
  onAdded: (name: string, recoveryCodes?: string[]) => void;
}) {
  const { t } = useTranslation();
  const add = useAddPasskey();
  const [name, setName] = useState("");

  return (
    <ConfirmPasswordForm
      submitLabel={t("auth.passkeys.addDialog.submit")}
      busy={add.isPending}
      incomplete={name.trim() === ""}
      error={add.error && passkeyErrorMessage(t, add.error)}
      onCancel={onCancel}
      onSubmit={(currentPassword) =>
        add.mutate(
          { name: name.trim(), currentPassword },
          { onSuccess: ({ passkey, recoveryCodes }) => onAdded(passkey.name, recoveryCodes) },
        )
      }
    >
      <div className="flex flex-col gap-1 rounded-md bg-muted/60 px-3 py-2 text-sm">
        <strong>{t("auth.passkeys.addDialog.sharedTitle")}</strong>
        <p className="text-muted-foreground">{t("auth.passkeys.addDialog.sharedBody")}</p>
      </div>
      <NameField value={name} onChange={setName} />
    </ConfirmPasswordForm>
  );
}

function RenamePasskey({
  passkey,
  onCancel,
  onRenamed,
}: {
  passkey: Passkey;
  onCancel: () => void;
  onRenamed: () => void;
}) {
  const { t } = useTranslation();
  const rename = useRenamePasskey();
  const [name, setName] = useState(passkey.name);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        rename.mutate({ id: passkey.id, name: name.trim() }, { onSuccess: onRenamed });
      }}
    >
      {rename.error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {passkeyErrorMessage(t, rename.error)}
        </p>
      )}
      <NameField value={name} onChange={setName} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={rename.isPending || name.trim() === ""}>
          {rename.isPending ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" disabled={rename.isPending} onClick={onCancel}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

function RemovePasskey({
  passkey,
  isLast,
  onCancel,
  onRemoved,
}: {
  passkey: Passkey;
  isLast: boolean;
  onCancel: () => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const remove = useRemovePasskey();

  return (
    <ConfirmPasswordForm
      destructive
      submitLabel={t("auth.passkeys.removeDialog.submit")}
      busy={remove.isPending}
      error={remove.error && passkeyErrorMessage(t, remove.error)}
      onCancel={onCancel}
      onSubmit={(currentPassword) =>
        remove.mutate({ id: passkey.id, currentPassword }, { onSuccess: onRemoved })
      }
    >
      <p className="text-sm">{t("auth.passkeys.removeDialog.body", { name: passkey.name })}</p>
      {isLast && <p className="text-sm">{t("auth.passkeys.removeDialog.last")}</p>}
    </ConfirmPasswordForm>
  );
}

function RenewCodes({
  onCancel,
  onRenewed,
}: {
  onCancel: () => void;
  onRenewed: (codes: string[]) => void;
}) {
  const { t } = useTranslation();
  const renew = useRenewRecoveryCodes();

  return (
    <ConfirmPasswordForm
      submitLabel={t("auth.passkeys.renewDialog.submit")}
      busy={renew.isPending}
      error={renew.error && passkeyErrorMessage(t, renew.error)}
      onCancel={onCancel}
      onSubmit={(currentPassword) => renew.mutate(currentPassword, { onSuccess: onRenewed })}
    >
      <p className="text-sm">{t("auth.passkeys.renewDialog.body")}</p>
    </ConfirmPasswordForm>
  );
}

function NameField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <TextField
      label={t("auth.passkeys.nameLabel")}
      hint={t("auth.passkeys.nameHint")}
      className="sm:max-w-sm"
      autoComplete="off"
      maxLength={TEXT_LIMITS.passkeyName}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
