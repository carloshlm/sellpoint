import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { SignInsHistory } from "@/components/system/sign-ins-history";
import { usePlan } from "@/lib/billing/use-plan";
import { useUsers } from "@/lib/rbac/hooks";

export const Route = createFileRoute("/system/sign-ins")({
  component: SystemSignInsPage,
});

/** F10-SIGNINS — Sistema → Inicios de sesión. */
function SystemSignInsPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="users:manage">
            <SignInsGate />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

/** Sin el módulo la pantalla ni se monta: el API respondería 402. */
function SignInsGate() {
  const { t } = useTranslation();
  if (usePlan().hasModule("sign_in_history")) {
    return <SystemSignInsContent />;
  }
  return (
    <div
      role="status"
      data-testid="sign-ins-gate"
      className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-center"
    >
      <p className="font-semibold text-lg">{t("users.signIns.page.title")}</p>
      <p className="text-muted-foreground text-sm">{t("users.signIns.notIncluded")}</p>
    </div>
  );
}

function SystemSignInsContent() {
  const { t } = useTranslation();
  const { data: users = [] } = useUsers();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-semibold text-2xl">{t("users.signIns.page.title")}</h1>
        <p className="text-muted-foreground text-sm">{t("users.signIns.page.subtitle")}</p>
      </div>
      <SignInsHistory users={users.filter(({ isSupport }) => !isSupport)} />
      {/* Siempre: sin esto, la lista parecería completa y no lo está. */}
      <p className="text-muted-foreground text-xs">{t("users.signIns.withoutSupport")}</p>
    </div>
  );
}
