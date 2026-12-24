import { SignInsHistory } from "@/components/system/sign-ins-history";
import { useTenantUsers } from "@/lib/admin/hooks";

/** F10-SIGNINS-02 — todos los del negocio, también los de soporte, que él no ve. */
export function TenantSignInsTab({ tenantId }: { tenantId: string }) {
  const { data: users = [] } = useTenantUsers(tenantId);
  return <SignInsHistory users={users} />;
}
