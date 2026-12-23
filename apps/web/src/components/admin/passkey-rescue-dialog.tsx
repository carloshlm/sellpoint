import { fullName, passkeyRescueSchema } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { useResetTenantUserPasskeys } from "@/lib/admin/hooks";
import { passkeyErrorMessage } from "@/lib/auth/passkeys";
import type { UserDetail } from "@/lib/rbac/api";

const REASON_MAX = 300;

/** F10-PASSKEY — el rescate desde el backoffice, con el motivo que va a la bitácora. */
export function PasskeyRescueDialog({
  tenantId,
  user,
  onClose,
}: {
  tenantId: string;
  user: UserDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const rescue = useResetTenantUserPasskeys(tenantId);
  const [reason, setReason] = useState("");
  const name = fullName(user);
  const k = (suffix: string) =>
    t(`common.billing.admin.tenants.users.passkeys.${suffix}`, { name });

  return (
    <ConfirmDialog
      data-testid="passkey-rescue-dialog"
      title={k("title")}
      body={k(user.passkeyRequired ? "bodyRequired" : "body")}
      confirmLabel={k("confirm")}
      cancelLabel={t("common.form.cancel")}
      busy={rescue.isPending}
      confirmDisabled={!passkeyRescueSchema.safeParse({ reason }).success}
      error={rescue.error ? passkeyErrorMessage(t, rescue.error) : undefined}
      onCancel={onClose}
      onConfirm={() =>
        rescue.mutate({ userId: user.id, reason: reason.trim() }, { onSuccess: onClose })
      }
    >
      <TextAreaField
        label={k("reasonLabel")}
        hint={k("reasonHint")}
        rows={3}
        maxLength={REASON_MAX}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
    </ConfirmDialog>
  );
}
