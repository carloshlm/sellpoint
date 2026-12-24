import { fullName } from "@sellpoint/shared";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetTenantUserSupport } from "@/lib/admin/hooks";
import type { UserDetail } from "@/lib/rbac/api";

/**
 * F10-SIGNINS-02 — se deshace con un clic, pero se pregunta: lo que cambia es lo
 * que ve el negocio, y desde el backoffice no se nota.
 */
export function SupportUserDialog({
  tenantId,
  user,
  onClose,
}: {
  tenantId: string;
  user: UserDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const setSupport = useSetTenantUserSupport(tenantId);
  const name = fullName(user);
  const k = (suffix: string) => t(`common.billing.admin.tenants.users.support.${suffix}`, { name });

  return (
    <ConfirmDialog
      data-testid="support-user-dialog"
      title={k("title")}
      body={k("body")}
      confirmLabel={k("mark")}
      confirmVariant="default"
      cancelLabel={t("common.form.cancel")}
      busy={setSupport.isPending}
      error={setSupport.error?.message}
      onCancel={onClose}
      onConfirm={() =>
        setSupport.mutate({ userId: user.id, isSupport: true }, { onSuccess: onClose })
      }
    />
  );
}
