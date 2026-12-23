import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { UserDetail } from "@/lib/rbac/api";

/** F10-PASSKEY — si esta persona ya entra con passkey, o si se la exigen y le falta registrarla. */
export function PasskeyBadge({ user }: { user: UserDetail }) {
  const { t } = useTranslation();
  if (user.passkeyCount > 0) {
    return <Badge>{t("users.table.withPasskey")}</Badge>;
  }
  return user.passkeyRequired ? (
    <Badge variant="warning">{t("users.table.passkeyMissing")}</Badge>
  ) : null;
}
