import { fullName, MAX_PASSKEYS_PER_USER } from "@sellpoint/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { AppLayout } from "@/components/layout/app-layout";
import { UserForm } from "@/components/system/user-form";
import { UserPasskeysDialog } from "@/components/system/user-passkeys-dialog";
import { UserSessionsDialog } from "@/components/system/user-sessions-dialog";
import { UsersTable } from "@/components/system/users-table";
import { Button } from "@/components/ui/button";
import { SuccessNotice } from "@/components/ui/success-notice";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import type { ApiError } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useForgotPassword } from "@/lib/auth/hooks";
import { usePermissions } from "@/lib/auth/permissions";
import { usePlan } from "@/lib/billing/use-plan";
import type { UserDetail } from "@/lib/rbac/api";
import {
  useCreateUser,
  useReactivateUser,
  useReplaceWarehouseScope,
  useResendInvitation,
  useRoles,
  useSuspendUser,
  useUpdateUser,
  useUsers,
  useWarehouseScope,
} from "@/lib/rbac/hooks";
import type { UserFormValues } from "@/lib/rbac/schemas";
import { cn } from "@/lib/utils";
import { useWarehouses } from "@/lib/warehouses/hooks";
import { useAuthStore } from "@/stores/auth.store";

export const Route = createFileRoute("/system/users")({
  component: SystemUsersPage,
});

/**
 * F1-WEB-USERS-01. Lista completa del tenant (`GET /users`, sin paginar en
 * servidor — decisión del proposal: server-side "cuando duela"). Gate por
 * `users:read` (D2); `canManage` viaja como PROP a `UsersTable` (D1) para
 * reservar la columna "Acciones" (menú `⋮`, F1-WEB-USERS-04, WU5, Batch 3).
 */
function SystemUsersPage() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <PermissionGate need="users:read">
            <SystemUsersContent />
          </PermissionGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

type FormState = { mode: "create" } | { mode: "edit"; user: UserDetail };

/**
 * F1-WEB-USERS-02/03 (Batch 2). Alta/edición viven en este container: el
 * form (`UserForm`) es presentacional puro, el wiring de mutaciones y el
 * mapeo del 409 `users.email_taken` a error de campo viven acá.
 *
 * `useRoles({ enabled: canManage && canListRoles })`: pedir el catálogo de
 * roles sin `users:manage` sería la request inútil que S6 (f1-web-auth)
 * mandó evitar — un actor solo-lectura nunca ve el form que la necesita.
 *
 * W1 (verify-report #341): `GET /roles` exige `roles:read`, no
 * `users:manage` — un rol custom con `users:manage` sin `roles:read` es
 * perfectamente construible. Pedirlo igual pegaba un 403 silencioso (0
 * checkboxes, alta imposible sin mensaje); ahora el fetch ni se dispara sin
 * el permiso, y el form lo dice en vez de mostrar un checklist vacío.
 */
function SystemUsersContent() {
  const { t } = useTranslation();
  const { has } = usePermissions();
  const canManage = has("users:manage");
  const canListRoles = has("roles:read");
  const hasTrustedDevices = usePlan().hasModule("trusted_devices");
  const actorPermissionCodes = useAuthStore((state) => state.user?.permissions ?? []);

  const { data, isPending, isError, error: usersError } = useUsers();
  const { data: roles, isError: rolesError } = useRoles({ enabled: canManage && canListRoles });
  const rolesUnavailable = !canListRoles || rolesError;
  const createUserMutation = useCreateUser();
  const updateUserMutation = useUpdateUser();
  const replaceScopeMutation = useReplaceWarehouseScope();
  const suspendUserMutation = useSuspendUser();
  const reactivateUserMutation = useReactivateUser();
  const resendInvitationMutation = useResendInvitation();
  const forgotPasswordMutation = useForgotPassword();
  const actorId = useAuthStore((state) => state.user?.id ?? "");

  const [formState, setFormState] = useState<FormState | null>(null);
  const [passkeysOf, setPasskeysOf] = useState<UserDetail | null>(null);
  const [sessionsOf, setSessionsOf] = useState<UserDetail | null>(null);

  // F3-NAV-03: el alcance del usuario que se está editando (en alta, `enabled: false`).
  const editingUserId = formState?.mode === "edit" ? formState.user.id : undefined;
  const warehouseScopeQuery = useWarehouseScope(editingUserId);
  const { data: warehousesData } = useWarehouses();
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  function openCreate() {
    setEmailError(null);
    setFormError(null);
    setConfirmation(null);
    setActionFeedback(null);
    setFormState({ mode: "create" });
  }

  function openEdit(user: UserDetail) {
    setEmailError(null);
    setFormError(null);
    setConfirmation(null);
    setActionFeedback(null);
    setFormState({ mode: "edit", user });
  }

  function closeForm() {
    setFormState(null);
  }

  function handleApiError(error: ApiError) {
    if (error.code === "users.email_taken") {
      setEmailError(error.message);
      return;
    }
    setFormError(error.statusCode === 0 ? t("common.errors.network") : error.message);
  }

  function handleSubmit(values: UserFormValues) {
    if (!formState) return;
    setEmailError(null);
    setFormError(null);

    if (formState.mode === "create") {
      // `warehouseIds` no viaja en el alta: el endpoint de alcance necesita un
      // `:id` que nace recién ahora, y `createUserSchema` no lo acepta.
      // `warehouseIds` NO viaja (es otro recurso y el usuario aún no tiene id),
      // pero `defaultWarehouseId` SÍ: es una columna del usuario. `""` es
      // "sin asignar" y se traduce a `null` para el API.
      const {
        warehouseIds: _scope,
        defaultWarehouseId,
        secondLastName,
        passkeyRequired,
        trustedDeviceRequired,
        maxPasskeys,
        ...resto
      } = values;
      const alta = {
        ...resto,
        // F1-NAME-10: en el ALTA, vacío es «no lo capturé» y no viaja — nadie
        // nace con un `null` explícito redundante.
        ...(secondLastName ? { secondLastName } : {}),
        ...(defaultWarehouseId ? { defaultWarehouseId } : {}),
        ...(passkeyRequired ? { passkeyRequired } : {}),
        ...(trustedDeviceRequired ? { trustedDeviceRequired } : {}),
        ...(maxPasskeys !== MAX_PASSKEYS_PER_USER ? { maxPasskeys } : {}),
      };
      createUserMutation.mutate(alta, {
        onSuccess: () => {
          setFormState(null);
          setConfirmation(t("users.form.createSuccess", { email: values.email }));
        },
        onError: handleApiError,
      });
      return;
    }

    const {
      email: _email,
      warehouseIds: scopeSeleccionado,
      defaultWarehouseId,
      secondLastName,
      passkeyRequired,
      trustedDeviceRequired,
      maxPasskeys,
      ...resto
    } = values;
    const warehouseIds = scopeSeleccionado ?? [];
    // Solo si CAMBIÓ. El API distingue "no lo toques" (ausente) de "quítalo"
    // (`null`), y mandarlo siempre haría que cada PATCH reescribiera un campo
    // que nadie tocó — ruido en la auditoría y una reescritura de más.
    const asignadoAnterior = formState.user.defaultWarehouseId ?? "";
    const asignadoNuevo = defaultWarehouseId ?? "";
    // F1-NAME-10: en la EDICIÓN, vacío BORRA (`null`) — y solo viaja si cambió,
    // para no reescribir un campo que nadie tocó. Antes el schema convertía el
    // vacío en `undefined` y el valor viejo sobrevivía al intento de limpiarlo.
    const segundoAnterior = formState.user.secondLastName ?? "";
    const input = {
      ...resto,
      ...(secondLastName !== segundoAnterior ? { secondLastName: secondLastName || null } : {}),
      ...(asignadoNuevo !== asignadoAnterior ? { defaultWarehouseId: asignadoNuevo || null } : {}),
      ...(passkeyRequired !== formState.user.passkeyRequired ? { passkeyRequired } : {}),
      ...(trustedDeviceRequired !== formState.user.trustedDeviceRequired
        ? { trustedDeviceRequired }
        : {}),
      ...(maxPasskeys !== formState.user.maxPasskeys ? { maxPasskeys } : {}),
    };
    const userId = formState.user.id;
    updateUserMutation.mutate(
      { id: userId, input },
      {
        onSuccess: () => {
          // El alcance es OTRO recurso (`PUT /users/:id/warehouse-scope`), así
          // que va en su propia llamada — y solo si cambió: un PUT idéntico
          // ensuciaría la auditoría con un cambio que no ocurrió.
          const anterior = warehouseScopeQuery.data ?? [];
          const cambio =
            anterior.length !== warehouseIds.length ||
            warehouseIds.some((id) => !anterior.includes(id));
          if (cambio) {
            replaceScopeMutation.mutate({ userId, warehouseIds });
          }
          setFormState(null);
          // W3 (verify-report #341): editar un usuario no daba feedback de
          // éxito — mismo patrón que la alta (`confirmation`).
          setConfirmation(t("users.form.editSuccess"));
        },
        onError: handleApiError,
      },
    );
  }

  const isSubmitting = createUserMutation.isPending || updateUserMutation.isPending;

  /**
   * Errores de las acciones de fila (suspender/reactivar/reenviar): el 409 se
   * muestra como banner sin desmontar la tabla (D10) — los prevenibles ya
   * están evitados client-side por `UserRowActions`, esto es la red de
   * seguridad si igual llegan (p. ej. un cambio de estado concurrente).
   */
  function handleActionError(error: ApiError) {
    setActionFeedback({
      type: "error",
      message: error.statusCode === 0 ? t("common.errors.network") : error.message,
    });
  }

  function handleSuspend(user: UserDetail) {
    setActionFeedback(null);
    suspendUserMutation.mutate(user.id, {
      onSuccess: () =>
        setActionFeedback({
          type: "success",
          message: t("users.actions.suspendSuccess", { name: fullName(user) }),
        }),
      onError: handleActionError,
    });
  }

  function handleReactivate(user: UserDetail) {
    setActionFeedback(null);
    reactivateUserMutation.mutate(user.id, {
      onSuccess: () =>
        setActionFeedback({
          type: "success",
          message: t("users.actions.reactivateSuccess", { name: fullName(user) }),
        }),
      onError: handleActionError,
    });
  }

  function handleResendInvitation(user: UserDetail) {
    setActionFeedback(null);
    resendInvitationMutation.mutate(user.id, {
      onSuccess: () =>
        setActionFeedback({
          type: "success",
          message: t("users.actions.resendInvitationSuccess", { name: fullName(user) }),
        }),
      onError: handleActionError,
    });
  }

  /**
   * Reusa el endpoint público `POST /auth/forgot-password` (D del proposal:
   * sin endpoint admin nuevo). Responde 202 anti-enumeración SIEMPRE — el
   * copy de éxito NUNCA confirma que el correo existe, ni acá ni en
   * `/forgot-password` (mismo criterio que `auth.forgot.successBody`).
   */
  function handleResetPassword(user: UserDetail) {
    setActionFeedback(null);
    forgotPasswordMutation.mutate(user.email, {
      onSuccess: () =>
        setActionFeedback({ type: "success", message: t("users.actions.resetPasswordSuccess") }),
      onError: handleActionError,
    });
  }

  function handlePasskeys(user: UserDetail) {
    setActionFeedback(null);
    setPasskeysOf(user);
  }

  function handleSessions(user: UserDetail) {
    setActionFeedback(null);
    setSessionsOf(user);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" data-testid="system-users-title">
            {t("users.page.title")}
          </h1>
          <p className="text-sm text-muted-foreground">{t("users.page.subtitle")}</p>
        </div>
        {canManage && !formState && (
          <Button type="button" onClick={openCreate}>
            {t("users.form.newUser")}
          </Button>
        )}
      </div>
      {confirmation && (
        // El formulario es largo y se guarda desde abajo: el aviso se lleva el foco
        // para que la pantalla suba hasta él y se vea la lista.
        <SuccessNotice testId="user-form-confirmation">{confirmation}</SuccessNotice>
      )}
      {actionFeedback && (
        <p
          role={actionFeedback.type === "error" ? "alert" : "status"}
          data-testid="user-action-feedback"
          className={cn(
            "rounded-md px-3 py-2 text-sm",
            actionFeedback.type === "error"
              ? "bg-destructive/10 text-destructive"
              : "bg-success-soft text-success",
          )}
        >
          {actionFeedback.message}
        </p>
      )}
      {isPending && <TableSkeleton columns={canManage ? 5 : 4} label={t("users.table.loading")} />}
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          {/* El motivo, no solo el síntoma: sesión, permiso, red o servidor. */}
          {apiErrorMessage(t, usersError, "users.table.error")}
        </p>
      )}
      {formState && canManage && (formState.mode === "create" || warehouseScopeQuery.isSuccess) && (
        <UserForm
          // C1 (verify-report #341): sin `key`, React reconcilia la MISMA
          // instancia del form al cambiar de fila (Ana → Beto sin cerrar) y
          // react-hook-form ignora el cambio de `defaultValues` — el PATCH
          // termina llevando los datos y roleIds del usuario ANTERIOR. La
          // `key` fuerza un remount (y por lo tanto un `useForm` nuevo) cada
          // vez que cambia el modo o el usuario editado.
          key={formState.mode === "edit" ? formState.user.id : "create"}
          mode={formState.mode}
          user={formState.mode === "edit" ? formState.user : undefined}
          roles={roles ?? []}
          rolesUnavailable={rolesUnavailable}
          actorPermissionCodes={actorPermissionCodes}
          warehouses={warehousesData}
          warehouseScope={warehouseScopeQuery.data}
          canLimitDevices={hasTrustedDevices}
          isSelf={editingUserId === actorId}
          isSubmitting={isSubmitting}
          emailError={emailError}
          formError={formError}
          onSubmit={handleSubmit}
          onCancel={closeForm}
        />
      )}
      {data && (
        <UsersTable
          users={data}
          canManage={canManage}
          showDeviceRule={hasTrustedDevices}
          actorId={actorId}
          onEdit={openEdit}
          onSuspend={handleSuspend}
          onReactivate={handleReactivate}
          onResendInvitation={handleResendInvitation}
          onResetPassword={handleResetPassword}
          onPasskeys={handlePasskeys}
          onSessions={handleSessions}
        />
      )}
      {sessionsOf && <UserSessionsDialog user={sessionsOf} onClose={() => setSessionsOf(null)} />}
      {passkeysOf && (
        <UserPasskeysDialog
          user={passkeysOf}
          onClose={() => setPasskeysOf(null)}
          onReset={() => {
            setActionFeedback({
              type: "success",
              message: t(
                passkeysOf.passkeyRequired
                  ? "users.actions.passkeysResetRequired"
                  : "users.actions.passkeysResetSuccess",
                { name: fullName(passkeysOf) },
              ),
            });
            setPasskeysOf(null);
          }}
        />
      )}
    </div>
  );
}
