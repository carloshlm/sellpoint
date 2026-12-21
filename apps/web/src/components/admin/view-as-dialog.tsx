import { fullName } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { TextAreaField } from "@/components/form/text-area-field";
import { useViewTenantUserAs } from "@/lib/admin/hooks";
import type { ApiError } from "@/lib/api";
import { VIEW_AS_PATH } from "@/lib/auth/view-as";
import type { UserDetail } from "@/lib/rbac/api";

const REASON_MIN = 5;
const REASON_MAX = 300;

/**
 * «Ver como este usuario» (Carlos, 2026-12-20): pide el motivo y abre la vista
 * en otra pestaña.
 *
 * La pestaña se abre VACÍA en el clic y se llena al llegar la respuesta: si se
 * abriera después de la petición, el navegador la bloquearía por no venir de un
 * clic. Se le quita `opener` para que lo que se vea ahí no alcance al backoffice.
 */
export function ViewAsDialog({
  tenantId,
  user,
  onClose,
}: {
  tenantId: string;
  user: UserDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const viewAs = useViewTenantUserAs(tenantId);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const k = (suffix: string, vars?: Record<string, string>) =>
    t(`common.billing.admin.tenants.users.viewAs.${suffix}`, vars);
  const length = reason.trim().length;

  const open = async () => {
    setError(null);
    const tab = window.open("", "_blank");
    if (!tab) {
      setError(k("popupBlocked"));
      return;
    }
    tab.opener = null;
    try {
      const { accessToken } = await viewAs.mutateAsync({ userId: user.id, reason: reason.trim() });
      tab.location.replace(`${window.location.origin}${VIEW_AS_PATH}#token=${accessToken}`);
      onClose();
    } catch (apiError) {
      tab.close();
      setError((apiError as ApiError).message);
    }
  };

  return (
    <ConfirmDialog
      data-testid="view-as-dialog"
      title={k("title", { name: fullName(user) })}
      body={k("body", { name: fullName(user) })}
      confirmVariant="default"
      confirmLabel={k("confirm")}
      cancelLabel={t("common.form.cancel")}
      busy={viewAs.isPending}
      confirmDisabled={length < REASON_MIN || length > REASON_MAX}
      error={error ?? undefined}
      onCancel={onClose}
      onConfirm={() => void open()}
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
