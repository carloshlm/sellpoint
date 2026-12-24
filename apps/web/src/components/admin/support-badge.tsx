import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** F10-SIGNINS-02 — solo en el backoffice: el negocio no ve los accesos de este usuario. */
export function SupportBadge() {
  const { t } = useTranslation();
  return (
    <Badge className="whitespace-nowrap">
      {t("common.billing.admin.tenants.users.support.badge")}
    </Badge>
  );
}
