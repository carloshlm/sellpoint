import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { ConfirmDeviceRemoval, DeviceForm } from "@/components/system/device-dialogs";
import { DeviceRequests } from "@/components/system/device-requests";
import { DevicesTable } from "@/components/system/devices-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SuccessNotice } from "@/components/ui/success-notice";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { apiErrorMessage } from "@/lib/api-error-message";
import { usePlan } from "@/lib/billing/use-plan";
import type { DeviceRequest, TrustedDevice } from "@/lib/devices/api";
import {
  useApproveDevice,
  useAuthorizeThisDevice,
  useRemoveDevice,
  useTrustedDevices,
  useUpdateDevice,
} from "@/lib/devices/hooks";

export const Route = createFileRoute("/system/devices")({
  component: SystemDevicesPage,
});

/** F10-PASSKEY-05 — Sistema → Equipos autorizados. */
function SystemDevicesPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="users:manage">
            <DevicesGate />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

/** Sin el módulo la pantalla ni se monta: el API respondería 402 a todo. */
function DevicesGate() {
  const { t } = useTranslation();
  if (usePlan().hasModule("trusted_devices")) {
    return <SystemDevicesContent />;
  }
  return (
    <div
      role="status"
      data-testid="devices-gate"
      className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-card p-8 text-center"
    >
      <p className="font-semibold text-lg">{t("users.devices.page.title")}</p>
      <p className="text-muted-foreground text-sm">{t("users.devices.notIncluded")}</p>
    </div>
  );
}

type Action =
  | { kind: "authorize" }
  | { kind: "approve"; request: DeviceRequest }
  | { kind: "reject"; request: DeviceRequest }
  | { kind: "edit"; device: TrustedDevice }
  | { kind: "remove"; device: TrustedDevice };

function SystemDevicesContent() {
  const { t } = useTranslation();
  const { data, isPending, error } = useTrustedDevices();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const open = (next: Action) => {
    setNotice(null);
    setAction(next);
  };
  const finish = (message: string) => {
    setNotice(message);
    setAction(null);
  };
  const thisIsAuthorized = data?.devices.some((device) => device.current) ?? false;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-semibold text-2xl">{t("users.devices.page.title")}</h1>
          <p className="text-muted-foreground text-sm">{t("users.devices.page.subtitle")}</p>
        </div>
        {data && !thisIsAuthorized && (
          <Button type="button" onClick={() => open({ kind: "authorize" })}>
            {t("users.devices.authorizeThis")}
          </Button>
        )}
      </div>
      {notice && <SuccessNotice testId="devices-notice">{notice}</SuccessNotice>}
      {isPending && <TableSkeleton columns={6} label={t("users.devices.loading")} />}
      {error && !data && (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(t, error, "users.devices.error")}
        </p>
      )}
      {data && data.requests.length > 0 && (
        <DeviceRequests
          requests={data.requests}
          onApprove={(request) => open({ kind: "approve", request })}
          onReject={(request) => open({ kind: "reject", request })}
        />
      )}
      {data?.devices.length === 0 && (
        <p className="text-muted-foreground text-sm">{t("users.devices.empty")}</p>
      )}
      {data && data.devices.length > 0 && (
        <>
          <DevicesTable
            devices={data.devices}
            onEdit={(device) => open({ kind: "edit", device })}
            onRemove={(device) => open({ kind: "remove", device })}
          />
          {/* Siempre, como en «Inicios de sesión»: sin esto, el dato parecería completo. */}
          <p className="text-muted-foreground text-xs">{t("users.devices.withoutSupport")}</p>
        </>
      )}
      {action && <DeviceAction action={action} onDone={finish} onClose={() => setAction(null)} />}
    </div>
  );
}

const DIALOG_TITLE: Record<Action["kind"], string> = {
  authorize: "users.devices.authorizeThis",
  approve: "users.devices.approveDialog.title",
  reject: "users.devices.rejectDialog.title",
  edit: "users.devices.editDialog.title",
  remove: "users.devices.removeDialog.title",
};

function DeviceAction({
  action,
  onDone,
  onClose,
}: {
  action: Action;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const authorize = useAuthorizeThisDevice();
  const approve = useApproveDevice();
  const update = useUpdateDevice();
  const remove = useRemoveDevice();

  return (
    <Dialog open title={t(DIALOG_TITLE[action.kind])} closeOnOutside={false} onClose={onClose}>
      {action.kind === "authorize" && (
        <DeviceForm
          submitLabel={t("users.devices.authorize")}
          saving={authorize}
          onCancel={onClose}
          onSubmit={(settings) =>
            authorize.mutate(settings, {
              onSuccess: () => onDone(t("users.devices.authorized", { name: settings.name })),
            })
          }
        >
          <p className="text-sm">{t("users.devices.authorizeBody")}</p>
        </DeviceForm>
      )}
      {action.kind === "approve" && (
        <DeviceForm
          suggestedUserIds={action.request.requestedById ? [action.request.requestedById] : []}
          submitLabel={t("users.devices.authorize")}
          saving={approve}
          onCancel={onClose}
          onSubmit={(settings) =>
            approve.mutate(
              { id: action.request.id, settings },
              { onSuccess: () => onDone(t("users.devices.approved", { name: settings.name })) },
            )
          }
        >
          <p className="text-sm">
            {t("users.devices.approveDialog.body", {
              code: action.request.code,
              name: action.request.requestedBy,
            })}
          </p>
        </DeviceForm>
      )}
      {action.kind === "edit" && (
        <DeviceForm
          device={action.device}
          submitLabel={t("common.form.save")}
          saving={update}
          onCancel={onClose}
          onSubmit={(settings) =>
            update.mutate(
              { id: action.device.id, settings },
              { onSuccess: () => onDone(t("users.devices.saved", { name: settings.name })) },
            )
          }
        />
      )}
      {action.kind === "reject" && (
        <ConfirmDeviceRemoval
          submitLabel={t("users.devices.requests.reject")}
          saving={remove}
          onCancel={onClose}
          onConfirm={() =>
            remove.mutate(action.request.id, {
              onSuccess: () => onDone(t("users.devices.rejected")),
            })
          }
        >
          <p className="text-sm">
            {t("users.devices.rejectDialog.body", { name: action.request.requestedBy })}
          </p>
        </ConfirmDeviceRemoval>
      )}
      {action.kind === "remove" && (
        <ConfirmDeviceRemoval
          submitLabel={t("users.devices.remove")}
          saving={remove}
          onCancel={onClose}
          onConfirm={() =>
            remove.mutate(action.device.id, {
              onSuccess: () => onDone(t("users.devices.removed", { name: action.device.name })),
            })
          }
        >
          <p className="text-sm">
            {t("users.devices.removeDialog.body", { name: action.device.name })}
          </p>
          {action.device.current && (
            <p className="text-sm">{t("users.devices.removeDialog.current")}</p>
          )}
        </ConfirmDeviceRemoval>
      )}
    </Dialog>
  );
}
