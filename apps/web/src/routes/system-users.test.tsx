import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import type { AuthUser } from "@/stores/auth.store";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildWarehouse } from "@/test/warehouse-fixture";
import { createI18n } from "../i18n";
import * as authApi from "../lib/auth/api";
import { createQueryClient } from "../lib/query-client";
import * as rbacApi from "../lib/rbac/api";
import * as warehousesApi from "../lib/warehouses/api";
import { routeTree } from "../routeTree.gen";

/**
 * F1-WEB-USERS-01 (criterio "Verificar" del tablero: "lista de usuarios del
 * tenant visible") — mismo arnés que `auth-flows.test.tsx`: routeTree REAL,
 * `createQueryClient()` (nunca `new QueryClient()` — C1 de f1-web-auth), API
 * mockeada.
 */
vi.mock("../lib/rbac/api", () => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  suspendUser: vi.fn(),
  reactivateUser: vi.fn(),
  resendInvitation: vi.fn(),
  getUserPasskeys: vi.fn(),
  getUserSessions: vi.fn(),
  closeUserSessions: vi.fn(),
  resetUserPasskeys: vi.fn(),
  listRoles: vi.fn(),
  createRole: vi.fn(),
  updateRole: vi.fn(),
  deleteRole: vi.fn(),
  listPermissions: vi.fn(),
  getWarehouseScope: vi.fn(),
  replaceWarehouseScope: vi.fn(),
}));

vi.mock("../lib/warehouses/api", () => ({
  listWarehouses: vi.fn(),
  createWarehouse: vi.fn(),
  updateWarehouse: vi.fn(),
}));

// F1-WEB-USERS-04 (WU5): "Restablecer contraseña" reusa el endpoint público
// `POST /auth/forgot-password` (D del proposal) — mock PARCIAL, el resto del
// módulo (login, logout, etc.) sigue real porque `ProtectedRoute`/`AppLayout`
// lo necesitan intacto para montar la sesión ya seteada por `setAuth`.
//
// F1-WEB-USERS-05 (WU6, D3): editar el PROPIO usuario ahora dispara
// `resyncSession()` (`useUpdateUser`, `lib/rbac/hooks.ts`) → `getMe()` real.
// Se mockea también acá para no disparar una request de red de verdad.
vi.mock("../lib/auth/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/auth/api")>();
  return { ...actual, forgotPassword: vi.fn(), getMe: vi.fn() };
});

const mockedApi = vi.mocked(rbacApi);
const mockedWarehouses = vi.mocked(warehousesApi);
const mockedForgotPassword = vi.mocked(authApi.forgotPassword);
const mockedGetMe = vi.mocked(authApi.getMe);

const demoUser = (permissions: string[]): AuthUser => buildAuthUser({ permissions });

const USERS: rbacApi.UserDetail[] = [
  {
    id: "u1",
    email: "ana@acme.mx",
    firstName: "Ana",
    lastName: "García",
    secondLastName: null,
    status: "active",
    locale: "es",
    defaultWarehouseId: null,
    passkeyCount: 0,
    passkeyRequired: false,
    maxPasskeys: 5,
    isSupport: false,
    trustedDeviceRequired: false,
    roles: [{ id: "r1", name: "Cajero", systemKey: null }],
  },
  {
    id: "u2",
    email: "beto@acme.mx",
    firstName: "Beto",
    lastName: "López",
    secondLastName: null,
    status: "invited",
    locale: "es",
    defaultWarehouseId: null,
    passkeyCount: 0,
    passkeyRequired: false,
    maxPasskeys: 5,
    isSupport: false,
    trustedDeviceRequired: false,
    roles: [{ id: "r2", name: "Admin", systemKey: "admin" }],
  },
  {
    id: "u3",
    email: "carla@acme.mx",
    firstName: "Carla",
    lastName: "Ruiz",
    secondLastName: null,
    status: "active",
    locale: "es",
    defaultWarehouseId: null,
    passkeyCount: 0,
    passkeyRequired: false,
    maxPasskeys: 5,
    isSupport: false,
    trustedDeviceRequired: false,
    roles: [{ id: "r1", name: "Cajero", systemKey: null }],
  },
  {
    id: "u4",
    email: "dana@acme.mx",
    firstName: "Dana",
    lastName: "Soto",
    secondLastName: null,
    status: "suspended",
    locale: "es",
    defaultWarehouseId: null,
    passkeyCount: 0,
    passkeyRequired: false,
    maxPasskeys: 5,
    isSupport: false,
    trustedDeviceRequired: false,
    roles: [{ id: "r1", name: "Cajero", systemKey: null }],
  },
];

// Batch 2 (F1-WEB-USERS-02/03): roles usados por el checklist de D8. "Admin"
// exige `roles:manage` a propósito — ningún actor de estos tests lo tiene,
// así que ejercita el `disabled` de escalada sin inventar un tercer rol.
const ROLES: rbacApi.RoleSummary[] = [
  { id: "r1", name: "Cajero", systemKey: null, permissionCodes: ["sales:read"], userCount: 2 },
  {
    id: "r2",
    name: "Admin",
    systemKey: "admin",
    permissionCodes: ["users:manage", "roles:manage"],
    userCount: 1,
  },
];

// F3-NAV-03: los almacenes del checklist de alcance.
const ALMACENES: warehousesApi.Warehouse[] = [
  buildWarehouse(),
  buildWarehouse({ id: "w2", code: "ALM-002", name: "Bodega Norte" }),
];

// W2 (verify-report #341): `lng` opcional — instancia hermética de i18n
// (mismo patrón que `router.test.tsx`), sin depender de navigator.language.
async function renderRoute(path: string, lng?: "es" | "en") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const i18n = createI18n();
  if (lng) {
    await i18n.changeLanguage(lng);
  }
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

describe("/system/users", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mockedApi.listUsers.mockResolvedValue(USERS);
    mockedApi.listRoles.mockResolvedValue(ROLES);
    mockedGetMe.mockResolvedValue(
      demoUser(["users:read", "users:manage", "roles:read", "sales:read"]),
    );
    mockedWarehouses.listWarehouses.mockResolvedValue(ALMACENES);
    mockedApi.getWarehouseScope.mockResolvedValue([]);
    mockedApi.replaceWarehouseScope.mockResolvedValue([]);
  });

  it("F10-PASSKEY: el administrador ve las passkeys de alguien y se las quita", async () => {
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find((candidate) => candidate.id !== demoUser([]).id);
    if (!other) throw new Error("sin usuarios de prueba");
    mockedApi.listUsers.mockResolvedValue([{ ...other, passkeyCount: 1 }]);
    mockedApi.getUserPasskeys.mockResolvedValue({
      passkeys: [
        {
          id: "pk1",
          name: "Celular viejo",
          synced: true,
          createdAt: "2026-12-01T15:00:00.000Z",
          lastUsedAt: null,
        },
      ],
      recoveryCodesLeft: 10,
      required: false,
      max: 5,
    });
    mockedApi.resetUserPasskeys.mockResolvedValue({
      passkeys: [],
      recoveryCodesLeft: 0,
      required: false,
      max: 5,
    });
    await renderRoute("/system/users", "es");

    const row = (await screen.findByText(other.email)).closest("tr");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Passkeys" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Celular viejo")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Quitar passkeys" }));

    expect(await screen.findByTestId("user-action-feedback")).toHaveTextContent(
      /Quitamos las passkeys de/,
    );
    expect(mockedApi.resetUserPasskeys).toHaveBeenCalledWith(other.id, expect.anything());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("F10-SESS: el administrador ve dónde está abierta la cuenta de alguien y cierra una o todas", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find(({ id, status }) => id !== demoUser([]).id && status === "active");
    if (!other) throw new Error("sin usuarios de prueba");
    const till = {
      familyId: "f1",
      createdAt: "2026-12-01T15:00:00.000Z",
      lastUsedAt: "2026-12-02T15:00:00.000Z",
      expiresAt: "2026-12-09T15:00:00.000Z",
      browser: "Chrome",
      os: "Windows",
      deviceName: "Caja 1",
      ip: "189.1.2.3",
      country: "MX",
      current: false,
    };
    const phone = { ...till, familyId: "f2", browser: "Safari", os: "iPhone", deviceName: null };
    mockedApi.getUserSessions.mockResolvedValue([till, phone]);
    mockedApi.closeUserSessions.mockResolvedValueOnce([till]).mockResolvedValueOnce([]);
    await renderRoute("/system/users", "es");

    const row = (await screen.findByText(other.email)).closest("tr");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sesiones" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Equipo autorizado: Caja 1")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Cerrar la sesión de Safari · iPhone" }),
    );
    await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(1));
    expect(mockedApi.closeUserSessions).toHaveBeenLastCalledWith(other.id, "f2");

    await user.click(within(dialog).getByRole("button", { name: "Cerrar todas" }));
    expect(await within(dialog).findByText(/no tiene ninguna sesión abierta/)).toBeInTheDocument();
    expect(mockedApi.closeUserSessions).toHaveBeenLastCalledWith(other.id, null);
    expect(within(dialog).queryByRole("button", { name: "Cerrar todas" })).not.toBeInTheDocument();
  });

  it("F10-SIGNINS-02: las sesiones de soporte no se piden ni se muestran, y se pueden cerrar", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find(
      (candidate) => candidate.id !== demoUser([]).id && candidate.status === "active",
    );
    if (!other) throw new Error("sin usuarios de prueba");
    mockedApi.listUsers.mockResolvedValue([{ ...other, isSupport: true }]);
    mockedApi.closeUserSessions.mockResolvedValue([]);
    await renderRoute("/system/users", "es");

    const row = (await screen.findByText(other.email)).closest("tr");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sesiones" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/sus sesiones no se muestran/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Cargando/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/no tiene ninguna sesión abierta/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Cerrar todas" }));
    expect(await within(dialog).findByText("Cerramos todas sus sesiones.")).toBeInTheDocument();
    expect(mockedApi.closeUserSessions).toHaveBeenLastCalledWith(other.id, null);
    expect(mockedApi.getUserSessions).not.toHaveBeenCalled();
  });

  it("F10-SIGNINS-02: si lo marcaron con la lista ya abierta, dice lo mismo y se pueden cerrar", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find(({ id, status }) => id !== demoUser([]).id && status === "active");
    if (!other) throw new Error("sin usuarios de prueba");
    mockedApi.getUserSessions.mockRejectedValue({
      statusCode: 403,
      code: "users.support_sessions_hidden",
      message: "Las sesiones del soporte de SellPointy no se muestran",
      error: "Forbidden",
    });
    mockedApi.closeUserSessions.mockResolvedValue([]);
    await renderRoute("/system/users", "es");

    const row = (await screen.findByText(other.email)).closest("tr");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sesiones" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/sus sesiones no se muestran/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Cerrar todas" }));
    expect(await within(dialog).findByText(/no tiene ninguna sesión abierta/)).toBeInTheDocument();
    expect(mockedApi.closeUserSessions).toHaveBeenLastCalledWith(other.id, null);
  });

  it("F10-SESS: sin internet, la ventana dice que está cargando en vez de quedarse vacía", async () => {
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find(({ id, status }) => id !== demoUser([]).id && status === "active");
    if (!other) throw new Error("sin usuarios de prueba");
    await renderRoute("/system/users", "es");
    const row = (await screen.findByText(other.email)).closest("tr");
    onTestFinished(() => onlineManager.setOnline(true));
    onlineManager.setOnline(false);

    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sesiones" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Cargando sus sesiones…")).toBeInTheDocument();
  });

  it.each([
    ["ya marcado", true],
    ["marcado con la lista ya abierta", false],
  ])(
    "F10-SIGNINS-02: las passkeys de soporte no se muestran y se pueden quitar (%s)",
    async (_, isSupport) => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      const other = USERS.find((candidate) => candidate.id !== demoUser([]).id);
      if (!other) throw new Error("sin usuarios de prueba");
      mockedApi.listUsers.mockResolvedValue([{ ...other, passkeyCount: 1, isSupport }]);
      mockedApi.getUserPasskeys.mockRejectedValue({
        statusCode: 403,
        code: "users.support_passkeys_hidden",
        message: "Las passkeys del soporte de SellPointy no se muestran",
        error: "Forbidden",
      });
      mockedApi.resetUserPasskeys.mockResolvedValue({
        passkeys: [],
        recoveryCodesLeft: 0,
        required: false,
        max: 5,
      });
      await renderRoute("/system/users", "es");

      const row = (await screen.findByText(other.email)).closest("tr");
      await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Passkeys" }));

      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByText(/sus passkeys no se muestran/)).toBeInTheDocument();
      expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
      expect(within(dialog).queryByText(/Cargando/)).not.toBeInTheDocument();
      expect(mockedApi.getUserPasskeys).toHaveBeenCalledTimes(isSupport ? 0 : 1);

      await user.click(within(dialog).getByRole("button", { name: "Quitar passkeys" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(mockedApi.resetUserPasskeys.mock.calls[0]?.[0]).toBe(other.id);
    },
  );

  it("F10-PASSKEY: si el servidor no lo permite, el motivo se lee en el diálogo", async () => {
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    const other = USERS.find((candidate) => candidate.id !== demoUser([]).id);
    if (!other) throw new Error("sin usuarios de prueba");
    mockedApi.listUsers.mockResolvedValue([{ ...other, passkeyCount: 1 }]);
    mockedApi.getUserPasskeys.mockResolvedValue({
      passkeys: [],
      recoveryCodesLeft: 10,
      required: false,
      max: 5,
    });
    mockedApi.resetUserPasskeys.mockRejectedValue({
      statusCode: 403,
      code: "users.cannot_reset_higher_passkeys",
      message: "No puedes quitar las passkeys de alguien que tiene más permisos que tú",
      error: "Forbidden",
    });
    await renderRoute("/system/users", "es");

    const row = (await screen.findByText(other.email)).closest("tr");
    await user.click(within(row as HTMLElement).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Passkeys" }));
    await user.click(await screen.findByRole("button", { name: "Quitar passkeys" }));

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "más permisos que tú",
    );
  });

  it("sin users:read ni roles:read, el nav NO lista 'Sistema'", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["products:read"]));
    await renderRoute("/dashboard");

    expect(await screen.findByTestId("dashboard-title")).toBeInTheDocument();
    expect(screen.queryByLabelText("Sistema")).not.toBeInTheDocument();
  });

  it("sin users:read, visitar /system/users muestra el gate 'sin permiso' y NO la tabla", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["products:read"]));
    await renderRoute("/system/users");

    expect(await screen.findByText("No tienes permiso para ver esta sección.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(mockedApi.listUsers).not.toHaveBeenCalled();
  });

  it("con users:read (sin manage): la lista del tenant es visible, sin columna de acciones", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
    await renderRoute("/system/users");

    expect(await screen.findByText("Ana García")).toBeInTheDocument();
    expect(screen.getByText("Beto López")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Acciones" })).not.toBeInTheDocument();
  });

  // Carlos, 2026-12-08: «Usar las mismas siluetas en los listados». El aviso
  // para el lector sigue siendo el de esta pantalla, «Cargando usuarios…».
  it("mientras llegan los usuarios pinta la silueta de la tabla y avisa «Cargando usuarios…»", async () => {
    mockedApi.listUsers.mockReturnValue(new Promise(() => {}));
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
    await renderRoute("/system/users");

    const aviso = await screen.findByRole("status");
    expect(aviso).toHaveAttribute("aria-busy", "true");
    expect(aviso).toHaveTextContent("Cargando usuarios…");
    expect(aviso.querySelector('[data-slot="table-skeleton-head"]')).not.toBeNull();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("con users:read Y roles:read, el nav SÍ lista 'Sistema'", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["roles:read"]));
    await renderRoute("/dashboard");

    await waitFor(() => expect(screen.getByLabelText("Sistema")).toBeInTheDocument());
  });

  // Micro-tarea de cierre F1-WEB-USERS: dentro de "Sistema" cada link se
  // gatea por SU PROPIO :read — antes solo existía un link a /system/users
  // y /system/roles quedaba sin forma de navegar hacia él desde la UI.
  it("con users:read (sin roles:read): el nav lista 'Usuarios' pero NO 'Roles'", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
    await renderRoute("/dashboard");

    const usersLink = await screen.findByRole("link", { name: "Usuarios" });
    expect(usersLink).toHaveAttribute("href", "/system/users");
    expect(screen.queryByRole("link", { name: "Roles" })).not.toBeInTheDocument();
  });

  it("con roles:read (sin users:read): el nav lista 'Roles' pero NO 'Usuarios', y navega a /system/roles", async () => {
    const user = userEvent.setup();
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["roles:read"]));
    await renderRoute("/dashboard");

    expect(screen.queryByRole("link", { name: "Usuarios" })).not.toBeInTheDocument();
    const rolesLink = await screen.findByRole("link", { name: "Roles" });
    expect(rolesLink).toHaveAttribute("href", "/system/roles");

    await user.click(rolesLink);

    expect(await screen.findByTestId("system-roles-title")).toBeInTheDocument();
  });

  it("con users:manage la tabla reserva la columna de acciones (WU5 la llena)", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    await renderRoute("/system/users");

    expect(await screen.findByText("Ana García")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Acciones" })).toBeInTheDocument();
  });

  // W2 (verify-report #341): el escenario "Cambio de idioma" del spec
  // ("WHEN visita /system/users THEN todos los textos se muestran en
  // inglés") no tenía NINGÚN test — nada guardaba la regresión si se
  // agregaba una clave solo a es/users.json.
  it("con lng: 'en': el título, las columnas y las acciones se muestran en inglés", async () => {
    useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
    await renderRoute("/system/users", "en");

    expect(await screen.findByTestId("system-users-title")).toHaveTextContent("Users");
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New user" })).toBeInTheDocument();
    expect(screen.getByText("Ana García")).toBeInTheDocument();
  });

  // F1-WEB-USERS-02/03 (Batch 2): alta y edición de usuario.
  describe("alta y edición (F1-WEB-USERS-02/03)", () => {
    it("sin users:manage no aparecen los botones 'Nuevo usuario' ni 'Editar'", async () => {
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
      await renderRoute("/system/users");

      expect(await screen.findByText("Ana García")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Nuevo usuario" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
    });

    it("con users:manage: alta exitosa llama createUser, refresca la lista sin recargar y muestra la confirmación de invitación", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      const newUser: rbacApi.UserDetail = {
        id: "u3",
        email: "nueva@acme.mx",
        firstName: "Nueva",
        lastName: "Persona",
        secondLastName: null,
        status: "invited",
        locale: "es",
        defaultWarehouseId: null,
        passkeyCount: 0,
        passkeyRequired: false,
        maxPasskeys: 5,
        isSupport: false,
        trustedDeviceRequired: false,
        roles: [{ id: "r1", name: "Cajero", systemKey: null }],
      };
      mockedApi.listUsers.mockResolvedValueOnce(USERS).mockResolvedValueOnce([...USERS, newUser]);
      mockedApi.createUser.mockResolvedValue(newUser);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));
      await user.type(screen.getByLabelText("Email"), "nueva@acme.mx");
      await user.type(screen.getByLabelText("Nombre"), "Nueva");
      await user.type(screen.getByLabelText("Apellido paterno"), "Persona");
      await user.click(screen.getByRole("checkbox", { name: "Cajero" }));
      await user.click(screen.getByRole("button", { name: "Crear usuario" }));

      await waitFor(() =>
        expect(mockedApi.createUser).toHaveBeenCalledWith(
          {
            email: "nueva@acme.mx",
            firstName: "Nueva",
            lastName: "Persona",
            locale: "es",
            roleIds: ["r1"],
          },
          expect.anything(),
        ),
      );
      // La invitación la manda el backend solo (F1-INVITE ya cerrado); la UI
      // solo lo comunica, no dispara ningún request extra.
      expect(await screen.findByText(/Se invitó a nueva@acme\.mx/)).toBeInTheDocument();
      expect(await screen.findByText("Nueva Persona")).toBeInTheDocument();
    });

    it("con users:manage: email duplicado (409 users.email_taken) muestra error inline en el campo email y el formulario sigue abierto", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      mockedApi.createUser.mockRejectedValue({
        statusCode: 409,
        message: "Ese correo ya está en uso.",
        error: "Conflict",
        code: "users.email_taken",
      });

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));
      await user.type(screen.getByLabelText("Email"), "ana@acme.mx");
      await user.type(screen.getByLabelText("Nombre"), "Otra");
      await user.type(screen.getByLabelText("Apellido paterno"), "Persona");
      await user.click(screen.getByRole("checkbox", { name: "Cajero" }));
      await user.click(screen.getByRole("button", { name: "Crear usuario" }));

      expect(await screen.findByText("Ese correo ya está en uso.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Crear usuario" })).toBeInTheDocument();
    });

    it("con users:manage: editar un usuario llama updateUser sin email y la fila refleja los cambios", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      const [ana, beto] = USERS;
      if (!ana || !beto) throw new Error("fixture USERS debe tener 2 elementos");
      const updatedAna: rbacApi.UserDetail = { ...ana, lastName: "García Nueva" };
      mockedApi.listUsers.mockResolvedValueOnce(USERS).mockResolvedValueOnce([updatedAna, beto]);
      mockedApi.updateUser.mockResolvedValue(updatedAna);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      const rows = screen.getAllByRole("row");
      await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));

      const lastNameInput = await screen.findByLabelText("Apellido paterno");
      expect(lastNameInput).toHaveValue("García");
      await user.clear(lastNameInput);
      await user.type(lastNameInput, "García Nueva");
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() =>
        expect(mockedApi.updateUser).toHaveBeenCalledWith("u1", {
          firstName: "Ana",
          lastName: "García Nueva",
          locale: "es",
          roleIds: ["r1"],
        }),
      );
      expect(await screen.findByText("Ana García Nueva")).toBeInTheDocument();
      // W3 (verify-report #341): editar un usuario no daba NINGÚN feedback de
      // éxito, a diferencia de la alta ("Se invitó a...") y del guardado de
      // permisos (`roles.editor.saveSuccess`) — clave `users.form.editSuccess`
      // existía en es/en pero con 0 usos en código.
      expect(await screen.findByText("Los cambios se guardaron.")).toBeInTheDocument();
    });

    // C1 (verify-report #341): editar Ana y, SIN cerrar el form, editar Beto
    // — el form debe re-inicializarse con los datos de Beto (no seguir
    // mostrando los de Ana) y el PATCH debe llevar los datos y roleIds de
    // Beto, nunca los de Ana.
    it("con users:manage: editar Ana y luego Beto SIN cerrar el form muestra los datos de Beto y el PATCH lleva los datos de Beto (C1)", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      const [, beto] = USERS;
      if (!beto) throw new Error("fixture USERS debe tener al menos 2 elementos");
      const updatedBeto: rbacApi.UserDetail = { ...beto, lastName: "López Nuevo" };
      mockedApi.updateUser.mockResolvedValue(updatedBeto);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      const rows = screen.getAllByRole("row");
      await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
      expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");

      // SIN cerrar el form: abrir "Editar" en la fila de Beto (u2).
      await user.click(within(rows[2] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));

      const firstNameInput = await screen.findByLabelText("Nombre");
      await waitFor(() => expect(firstNameInput).toHaveValue("Beto"));
      expect(screen.getByLabelText("Apellido paterno")).toHaveValue("López");

      await user.clear(screen.getByLabelText("Apellido paterno"));
      await user.type(screen.getByLabelText("Apellido paterno"), "López Nuevo");
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() =>
        expect(mockedApi.updateUser).toHaveBeenCalledWith("u2", {
          firstName: "Beto",
          lastName: "López Nuevo",
          locale: "es",
          roleIds: ["r2"],
        }),
      );
    });

    // F1-WEB-USERS-05 (WU6, D3): gap dejado abierto en el batch 2 — editar el
    // PROPIO usuario (no solo el propio ROL desde /system/roles) también debe
    // re-sincronizar la sesión, porque `roleIds` viaja en `PATCH /users/:id`.
    it("con users:manage: editar el PROPIO usuario dispara resync de sesión — el store queda con los permisos frescos de getMe", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      const [ana, beto] = USERS;
      if (!ana || !beto) throw new Error("fixture USERS debe tener 2 elementos");
      const updatedAna: rbacApi.UserDetail = { ...ana, lastName: "García Nueva" };
      mockedApi.listUsers.mockResolvedValueOnce(USERS).mockResolvedValueOnce([updatedAna, beto]);
      mockedApi.updateUser.mockResolvedValue(updatedAna);
      mockedGetMe.mockResolvedValue(demoUser(["users:read", "users:manage", "roles:manage"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      const rows = screen.getAllByRole("row");
      await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
      const lastNameInput = await screen.findByLabelText("Apellido paterno");
      await user.clear(lastNameInput);
      await user.type(lastNameInput, "García Nueva");
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
      await waitFor(() => expect(mockedGetMe).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(useAuthStore.getState().user?.permissions).toEqual([
          "users:read",
          "users:manage",
          "roles:manage",
        ]),
      );
    });

    describe("«Exigir passkey» (F10-PASSKEY-03)", () => {
      const MANAGER = ["users:read", "users:manage", "roles:read", "sales:read"];

      async function openEditOf(name: string, actorId = "actor") {
        const user = userEvent.setup();
        useAuthStore
          .getState()
          .setAuth("jwt-demo", buildAuthUser({ id: actorId, permissions: MANAGER }));
        await renderRoute("/system/users");
        const row = (await screen.findByText(name)).closest("tr") as HTMLElement;
        await user.click(within(row).getByRole("button", { name: /Acciones/ }));
        await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
        return { user, box: await screen.findByRole("checkbox", { name: "Exigir passkey" }) };
      }

      it("al marcarla avisa que se cierra su sesión, y solo entonces viaja en el PATCH", async () => {
        mockedApi.updateUser.mockResolvedValue({ ...USERS[2], passkeyRequired: true } as never);
        const { user, box } = await openEditOf("Carla Ruiz");
        expect(box).not.toBeChecked();
        expect(screen.queryByText(/al guardar cerramos su sesión/)).not.toBeInTheDocument();

        await user.click(box);
        expect(screen.getByText(/al guardar cerramos su sesión/)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

        await waitFor(() =>
          expect(mockedApi.updateUser).toHaveBeenCalledWith(
            "u3",
            expect.objectContaining({ passkeyRequired: true }),
          ),
        );
      });

      it("si no cambió, no viaja", async () => {
        mockedApi.updateUser.mockResolvedValue(USERS[2] as never);
        const { user } = await openEditOf("Carla Ruiz");
        await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

        await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
        expect(mockedApi.updateUser.mock.calls[0]?.[1]).not.toHaveProperty("passkeyRequired");
      });

      it("a quien ya tiene passkey no se le cierra nada, y no se avisa", async () => {
        mockedApi.listUsers.mockResolvedValue([
          { ...(USERS[2] as rbacApi.UserDetail), passkeyCount: 1 },
        ]);
        const { user, box } = await openEditOf("Carla Ruiz");
        await user.click(box);

        expect(box).toBeChecked();
        expect(screen.queryByText(/al guardar cerramos su sesión/)).not.toBeInTheDocument();
      });

      it("nadie se la exige a sí mismo sin tener una: la casilla lo explica", async () => {
        const { box } = await openEditOf("Ana García", "u1");
        expect(box).toBeDisabled();
        expect(screen.getByText(/primero registra tu passkey en «Mi perfil»/)).toBeInTheDocument();
      });

      it("en el alta viaja con la invitación, y sin marcarla no viaja", async () => {
        const user = userEvent.setup();
        useAuthStore.getState().setAuth("jwt-demo", demoUser(MANAGER));
        mockedApi.createUser.mockResolvedValue(USERS[1] as never);
        await renderRoute("/system/users");
        for (const required of [true, false]) {
          await user.click(await screen.findByRole("button", { name: "Nuevo usuario" }));
          await user.type(screen.getByLabelText("Email"), "nuevo@acme.mx");
          await user.type(screen.getByLabelText("Nombre"), "Eva");
          await user.type(screen.getByLabelText("Apellido paterno"), "Paz");
          await user.click(await screen.findByRole("checkbox", { name: "Cajero" }));
          if (required) {
            await user.click(screen.getByRole("checkbox", { name: "Exigir passkey" }));
          }
          await user.click(screen.getByRole("button", { name: "Crear usuario" }));
          await screen.findByText(/Se invitó a nuevo@acme\.mx/);
        }

        const [first, second] = mockedApi.createUser.mock.calls.map(([input]) => input);
        expect(first).toMatchObject({ passkeyRequired: true });
        expect(second).not.toHaveProperty("passkeyRequired");
      });
    });

    describe("cuántas passkeys puede tener (F10-PASSKEY-06)", () => {
      const MANAGER = ["users:read", "users:manage", "roles:read", "sales:read"];
      const LABEL = "Passkeys que puede tener";

      async function openEditOf(user: Partial<rbacApi.UserDetail>) {
        const events = userEvent.setup();
        useAuthStore.getState().setAuth("jwt-demo", demoUser(MANAGER));
        mockedApi.listUsers.mockResolvedValue([{ ...(USERS[2] as rbacApi.UserDetail), ...user }]);
        mockedApi.updateUser.mockResolvedValue(USERS[2] as never);
        await renderRoute("/system/users");
        const row = (await screen.findByText("Carla Ruiz")).closest("tr") as HTMLElement;
        await events.click(within(row).getByRole("button", { name: /Acciones/ }));
        await events.click(await screen.findByRole("menuitem", { name: "Editar" }));
        return { events, field: await screen.findByLabelText(LABEL) };
      }

      const save = async (events: ReturnType<typeof userEvent.setup>) => {
        await events.click(screen.getByRole("button", { name: "Guardar cambios" }));
        await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
        return mockedApi.updateUser.mock.calls[0]?.[1];
      };

      it("se elige de 1 a 5, y solo si cambió viaja en el PATCH, como número", async () => {
        const { events, field } = await openEditOf({});
        expect(field).toHaveValue("5");
        expect(
          within(field)
            .getAllByRole("option")
            .map((option) => option.textContent),
        ).toEqual(["1", "2", "3", "4", "5"]);
        await events.selectOptions(field, "2");
        expect(await save(events)).toMatchObject({ maxPasskeys: 2 });
      });

      it("si no cambió, no viaja", async () => {
        const { events, field } = await openEditOf({ maxPasskeys: 3 });
        expect(field).toHaveValue("3");
        expect(await save(events)).not.toHaveProperty("maxPasskeys");
      });

      it("si ya tiene más de las que eliges, dice que no se le quita ninguna", async () => {
        const { events, field } = await openEditOf({ passkeyCount: 4 });
        expect(screen.queryByText(/no le quitamos ninguna/)).not.toBeInTheDocument();
        await events.selectOptions(field, "2");
        expect(
          screen.getByText(
            "Ya tiene 4: no le quitamos ninguna, pero no puede agregar otra hasta quitar las que sobran.",
          ),
        ).toBeInTheDocument();
      });

      it("con una sola y exigida, avisa que para cambiar de celular te necesita", async () => {
        const { events, field } = await openEditOf({ passkeyCount: 1 });
        await events.selectOptions(field, "1");
        expect(screen.queryByText(/te va a necesitar/)).not.toBeInTheDocument();
        await events.click(screen.getByRole("checkbox", { name: "Exigir passkey" }));
        expect(
          screen.getByText(
            "Con una sola, para cambiar de celular te va a necesitar: tendrás que usar «Quitar passkeys».",
          ),
        ).toBeInTheDocument();
      });

      it("en el alta viaja solo si elegiste otro número", async () => {
        const events = userEvent.setup();
        useAuthStore.getState().setAuth("jwt-demo", demoUser(MANAGER));
        mockedApi.createUser.mockResolvedValue(USERS[1] as never);
        await renderRoute("/system/users");
        for (const max of ["2", null]) {
          await events.click(await screen.findByRole("button", { name: "Nuevo usuario" }));
          await events.type(screen.getByLabelText("Email"), "nuevo@acme.mx");
          await events.type(screen.getByLabelText("Nombre"), "Eva");
          await events.type(screen.getByLabelText("Apellido paterno"), "Paz");
          await events.click(await screen.findByRole("checkbox", { name: "Cajero" }));
          if (max) {
            await events.selectOptions(screen.getByLabelText(LABEL), max);
          }
          await events.click(screen.getByRole("button", { name: "Crear usuario" }));
          await screen.findByText(/Se invitó a nuevo@acme\.mx/);
        }
        const [first, second] = mockedApi.createUser.mock.calls.map(([input]) => input);
        expect(first).toMatchObject({ maxPasskeys: 2 });
        expect(second).not.toHaveProperty("maxPasskeys");
      });
    });

    describe("«Solo desde equipos autorizados» (F10-PASSKEY-05)", () => {
      const LABEL = "Solo desde equipos autorizados";

      async function openEditOf(
        name: string,
        {
          permissions = ["users:read", "users:manage", "roles:read", "sales:read"],
          pro = true,
        } = {},
      ) {
        const user = userEvent.setup();
        const subscription = {
          ...buildAuthUser().subscription,
          modules: pro ? ["trusted_devices" as const] : [],
        };
        useAuthStore
          .getState()
          .setAuth("jwt-demo", buildAuthUser({ id: "actor", permissions, subscription }));
        await renderRoute("/system/users");
        const row = (await screen.findByText(name)).closest("tr") as HTMLElement;
        await user.click(within(row).getByRole("button", { name: /Acciones/ }));
        await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
        await screen.findByRole("checkbox", { name: "Exigir passkey" });
        return { user, row };
      }

      it("al marcarla avisa qué se cierra, y solo si cambió viaja en el PATCH", async () => {
        mockedApi.updateUser.mockResolvedValue(USERS[2] as never);
        const { user } = await openEditOf("Carla Ruiz");
        const box = screen.getByRole("checkbox", { name: LABEL });
        expect(box).not.toBeChecked();

        await user.click(box);
        expect(screen.getByText(/Al guardar cerramos las sesiones/)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

        await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
        const sent = mockedApi.updateUser.mock.calls[0]?.[1];
        expect(sent).toMatchObject({ trustedDeviceRequired: true });
        expect(sent).not.toHaveProperty("passkeyRequired");
      });

      it("sin el módulo no se ofrece ni se anuncia en la lista, y no viaja", async () => {
        mockedApi.listUsers.mockResolvedValue([
          { ...(USERS[2] as rbacApi.UserDetail), trustedDeviceRequired: true },
        ]);
        mockedApi.updateUser.mockResolvedValue(USERS[2] as never);
        const { user, row } = await openEditOf("Carla Ruiz", { pro: false });

        expect(screen.queryByRole("checkbox", { name: LABEL })).not.toBeInTheDocument();
        expect(within(row).queryByText("Solo equipos autorizados")).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Guardar cambios" }));
        await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
        expect(mockedApi.updateUser.mock.calls[0]?.[1]).not.toHaveProperty("trustedDeviceRequired");
      });

      it("a quien administra usuarios no se le limita: al darle ese rol, la casilla se apaga y lo explica", async () => {
        mockedApi.listUsers.mockResolvedValue([
          { ...(USERS[2] as rbacApi.UserDetail), trustedDeviceRequired: true },
        ]);
        mockedApi.updateUser.mockResolvedValue(USERS[2] as never);
        const { user, row } = await openEditOf("Carla Ruiz", {
          permissions: ["users:read", "users:manage", "roles:read", "roles:manage", "sales:read"],
        });
        expect(within(row).getByText("Solo equipos autorizados")).toBeInTheDocument();
        const box = screen.getByRole("checkbox", { name: LABEL });
        expect(box).toBeChecked();

        await user.click(await screen.findByRole("checkbox", { name: "Admin" }));
        expect(box).toBeDisabled();
        expect(box).not.toBeChecked();
        expect(
          screen.getByText(/siempre tiene que haber alguien que autorice/),
        ).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

        await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
        expect(mockedApi.updateUser.mock.calls[0]?.[1]).toMatchObject({
          trustedDeviceRequired: false,
        });
      });
    });

    it("con users:manage: un rol con permisos que el actor no posee aparece deshabilitado en el checklist (D8)", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));

      expect(await screen.findByRole("checkbox", { name: "Cajero" })).toBeEnabled();
      expect(screen.getByRole("checkbox", { name: "Admin" })).toBeDisabled();
    });

    // Fix del desvío del batch 2 (documentado en apply-progress): el disabled
    // era SIMÉTRICO — no dejaba QUITARLE a otro un rol que el actor no posee,
    // aunque `assertNoRoleAssignmentEscalation` solo valida el delta AGREGADO
    // (misma asimetría que D5). Beto (u2) ya tiene "Admin" asignado; el actor
    // (Ana) no tiene roles:manage — debe poder desasignárselo igual.
    it("con users:manage: un rol ya asignado que el actor no posee se puede QUITAR aunque no se pueda agregar (fix de asimetría D8)", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      const [, beto] = USERS;
      if (!beto) throw new Error("fixture USERS debe tener al menos 2 elementos");
      // Beto con AMBOS roles: quitarle "Admin" (escalado, no poseído por el
      // actor) no debe dejarlo sin roles — `roleIds.min(1)` bloquearía el
      // submit por una razón ajena a lo que este test verifica.
      const betoConAmbosRoles: rbacApi.UserDetail = {
        ...beto,
        roles: [
          { id: "r1", name: "Cajero", systemKey: null },
          { id: "r2", name: "Admin", systemKey: "admin" },
        ],
      };
      const betoSinAdmin: rbacApi.UserDetail = {
        ...beto,
        roles: [{ id: "r1", name: "Cajero", systemKey: null }],
      };
      mockedApi.listUsers.mockResolvedValueOnce([
        USERS[0] as rbacApi.UserDetail,
        betoConAmbosRoles,
        ...USERS.slice(2),
      ]);
      mockedApi.updateUser.mockResolvedValue(betoSinAdmin);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[2] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));

      const adminCheckbox = await screen.findByRole("checkbox", { name: "Admin" });
      expect(adminCheckbox).toBeChecked();
      expect(adminCheckbox).toBeEnabled();
      await user.click(adminCheckbox);
      expect(adminCheckbox).not.toBeChecked();

      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() =>
        expect(mockedApi.updateUser).toHaveBeenCalledWith("u2", {
          firstName: "Beto",
          lastName: "López",
          locale: "es",
          roleIds: ["r1"],
        }),
      );
    });

    // W1 (verify-report #341): `users:manage` sin `roles:read` hoy dispara
    // GET /roles igual y pega un 403 silencioso — 0 checkboxes, alta
    // imposible sin ningún mensaje. El fix debe: (a) NO llamar listRoles sin
    // roles:read, y (b) decirlo en el form en vez de mostrar un checklist
    // vacío que bloquea el submit para siempre.
    it("con users:manage pero SIN roles:read: no pide el catálogo de roles y el form explica por qué no hay checklist", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));

      expect(mockedApi.listRoles).not.toHaveBeenCalled();
      expect(
        await screen.findByText("Hace falta el permiso roles:read para poder asignar roles."),
      ).toBeInTheDocument();
      // La única casilla que queda es la de la passkey: no hay roles que marcar.
      expect(screen.getAllByRole("checkbox").map((box) => box.id)).toEqual(["passkey-required"]);
    });
  });

  // F1-WEB-USERS-04 (Batch 3, WU5): menú ⋮ de acciones por fila.
  describe("acciones de fila (F1-WEB-USERS-04)", () => {
    it("el menú de la propia fila (Ana) no ofrece 'Suspender' ni 'Reenviar invitación'", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Acciones" }));

      expect(await screen.findByRole("menuitem", { name: "Editar" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Suspender" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("menuitem", { name: "Reenviar invitación" }),
      ).not.toBeInTheDocument();
    });

    it("el menú de un usuario 'active' distinto del actor NO ofrece 'Reenviar invitación'", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      // fila 3 = Carla (u3, active, no es el actor)
      await user.click(within(rows[3] as HTMLElement).getByRole("button", { name: "Acciones" }));

      expect(await screen.findByRole("menuitem", { name: "Suspender" })).toBeInTheDocument();
      expect(
        screen.queryByRole("menuitem", { name: "Reenviar invitación" }),
      ).not.toBeInTheDocument();
    });

    it("suspender (con confirmación): llama suspendUser y la fila refresca con el estado nuevo", async () => {
      const user = userEvent.setup();
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      const [ana, beto, carla, dana] = USERS;
      if (!ana || !beto || !carla || !dana) throw new Error("fixture USERS incompleta");
      const suspendedCarla: rbacApi.UserDetail = { ...carla, status: "suspended" };
      mockedApi.listUsers
        .mockResolvedValueOnce(USERS)
        .mockResolvedValueOnce([ana, beto, suspendedCarla, dana]);
      mockedApi.suspendUser.mockResolvedValue(suspendedCarla);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[3] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Suspender" }));

      expect(confirmSpy).toHaveBeenCalled();
      await waitFor(() =>
        expect(mockedApi.suspendUser).toHaveBeenCalledWith("u3", expect.anything()),
      );
      expect(await screen.findByText("Carla Ruiz quedó suspendido.")).toBeInTheDocument();
      await waitFor(() =>
        expect(
          within(screen.getAllByRole("row")[3] as HTMLElement).getByText("Suspendido"),
        ).toBeInTheDocument(),
      );
      confirmSpy.mockRestore();
    });

    it("suspender: cancelar la confirmación NO llama suspendUser", async () => {
      const user = userEvent.setup();
      const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[3] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Suspender" }));

      expect(confirmSpy).toHaveBeenCalled();
      expect(mockedApi.suspendUser).not.toHaveBeenCalled();
      confirmSpy.mockRestore();
    });

    it("reactivar: llama reactivateUser (sin confirmación) y la fila refresca con el estado nuevo", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      const [ana, beto, carla, dana] = USERS;
      if (!ana || !beto || !carla || !dana) throw new Error("fixture USERS incompleta");
      const reactivatedDana: rbacApi.UserDetail = { ...dana, status: "active" };
      mockedApi.listUsers
        .mockResolvedValueOnce(USERS)
        .mockResolvedValueOnce([ana, beto, carla, reactivatedDana]);
      mockedApi.reactivateUser.mockResolvedValue(reactivatedDana);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[4] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Reactivar" }));

      await waitFor(() =>
        expect(mockedApi.reactivateUser).toHaveBeenCalledWith("u4", expect.anything()),
      );
      expect(await screen.findByText("Dana Soto quedó activo de nuevo.")).toBeInTheDocument();
      await waitFor(() =>
        expect(
          within(screen.getAllByRole("row")[4] as HTMLElement).getByText("Activo"),
        ).toBeInTheDocument(),
      );
    });

    it("reenviar invitación: llama resendInvitation (sin confirmación) y muestra el feedback", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      const [, beto] = USERS;
      if (!beto) throw new Error("fixture USERS incompleta");
      mockedApi.resendInvitation.mockResolvedValue(beto);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[2] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Reenviar invitación" }));

      await waitFor(() =>
        expect(mockedApi.resendInvitation).toHaveBeenCalledWith("u2", expect.anything()),
      );
      expect(await screen.findByText("Se reenvió la invitación a Beto López.")).toBeInTheDocument();
    });

    it("reenviar invitación: el 409 users.not_invited se muestra como error sin romper la tabla", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      mockedApi.resendInvitation.mockRejectedValue({
        statusCode: 409,
        message: "Este usuario ya no está invitado.",
        error: "Conflict",
        code: "users.not_invited",
      });

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      await user.click(within(rows[2] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Reenviar invitación" }));

      expect(await screen.findByText("Este usuario ya no está invitado.")).toBeInTheDocument();
      expect(await screen.findByText("Ana García")).toBeInTheDocument();
    });

    it("restablecer contraseña: llama forgotPassword con el email del usuario y muestra el copy anti-enumeración", async () => {
      const user = userEvent.setup();
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read", "users:manage"]));
      mockedForgotPassword.mockResolvedValue(undefined);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");
      const rows = screen.getAllByRole("row");
      // fila 3 = Carla (u3, active)
      await user.click(within(rows[3] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Restablecer contraseña" }));

      await waitFor(() =>
        expect(mockedForgotPassword).toHaveBeenCalledWith("carla@acme.mx", expect.anything()),
      );
      expect(
        await screen.findByText(
          "Si el correo existe, va a recibir instrucciones para restablecer la contraseña.",
        ),
      ).toBeInTheDocument();
    });
  });

  /**
   * F3-NAV-03 (CU-SYS-04) — deuda de F2-SCOPE-03: el API existe desde F2 y
   * la cara nunca se construyó, así que "el Encargado solo ve su sucursal" no
   * se podía configurar desde la app.
   *
   * Los estados salen de DATOS (permisos de los roles marcados, filas del
   * scope), nunca del nombre del rol ni de una cadena de copy.
   */
  /** Abre "Editar" en la fila que contiene ese nombre. Compartido por los dos
   * bloques que editan un usuario (F3-HOME-02 y F3-NAV-03). */
  async function abrirEdicionDe(user: ReturnType<typeof userEvent.setup>, nombre: string) {
    if (!useAuthStore.getState().user) {
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read"]));
    }
    await renderRoute("/system/users");
    await screen.findByText(nombre);
    const fila = screen.getByText(nombre).closest("tr") as HTMLElement;
    await user.click(within(fila).getByRole("button", { name: "Acciones" }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar" }));
  }

  /**
   * F3-HOME-02 — la sucursal ASIGNADA, distinta del alcance.
   *
   * Alcance = dónde PUEDE operar (una lista, vacío = todos).
   * Asignado = desde dónde opera POR DEFECTO (uno solo). El POS de F4 no puede
   * vender desde una lista: necesita una sucursal concreta.
   */
  describe("Sucursal asignada en el form de usuario (F3-HOME-02)", () => {
    it("viaja en el ALTA, a diferencia del alcance", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      mockedApi.createUser.mockResolvedValue(USERS[0] as rbacApi.UserDetail);
      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));
      await user.type(screen.getByLabelText("Email"), "nuevo@acme.mx");
      await user.type(screen.getByLabelText("Nombre"), "Nuevo");
      await user.type(screen.getByLabelText("Apellido paterno"), "Usuario");
      await user.click(screen.getByRole("checkbox", { name: "Cajero" }));
      await user.selectOptions(screen.getByLabelText("Sucursal asignada"), "w2");
      await user.click(screen.getByRole("button", { name: "Crear usuario" }));

      // Es una COLUMNA, no otro recurso: entra en el mismo POST y no hay
      // escritura parcial posible.
      await waitFor(() =>
        expect(mockedApi.createUser).toHaveBeenCalledWith(
          expect.objectContaining({ defaultWarehouseId: "w2" }),
          // React Query pasa su contexto como 2º argumento cuando el
          // `mutationFn` es la función del api directamente.
          expect.anything(),
        ),
      );
    });

    it("«Sin asignar» es una opción válida y explica qué implica", async () => {
      const user = userEvent.setup();
      await abrirEdicionDe(user, "Ana García");

      const select = await screen.findByLabelText("Sucursal asignada");
      expect(
        within(select as HTMLElement).getByRole("option", { name: "Sin asignar" }),
      ).toBeInTheDocument();
      expect(screen.getByTestId("default-warehouse-hint")).toBeInTheDocument();
    });

    it("editar manda el asignado en el PATCH", async () => {
      const user = userEvent.setup();
      mockedApi.updateUser.mockResolvedValue(USERS[0] as rbacApi.UserDetail);
      await abrirEdicionDe(user, "Ana García");

      await user.selectOptions(await screen.findByLabelText("Sucursal asignada"), "w1");
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() =>
        expect(mockedApi.updateUser).toHaveBeenCalledWith(
          "u1",
          expect.objectContaining({ defaultWarehouseId: "w1" }),
        ),
      );
    });

    /**
     * La regla que cose las dos cosas: con alcance marcado, una sucursal fuera
     * de él no se puede asignar — el API lo rechaza con 409 y la UI no debería
     * dejar llegar hasta ahí.
     */
    it("con alcance marcado, las sucursales fuera de él no se pueden asignar", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue(["w1"]);
      await abrirEdicionDe(user, "Ana García");

      const select = (await screen.findByLabelText("Sucursal asignada")) as HTMLSelectElement;
      const fuera = within(select).getByRole("option", {
        name: "Bodega Norte",
      }) as HTMLOptionElement;
      expect(fuera.disabled).toBe(true);
      expect(
        (within(select).getByRole("option", { name: "Central" }) as HTMLOptionElement).disabled,
      ).toBe(false);
    });
  });

  describe("Alcance por sucursal en el form de usuario (F3-NAV-03)", () => {
    it("lista un checkbox por sucursal, marcando los que el usuario ya tiene", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue(["w2"]);

      await abrirEdicionDe(user, "Ana García");

      expect(await screen.findByTestId("warehouse-scope-w1")).not.toBeChecked();
      expect(screen.getByTestId("warehouse-scope-w2")).toBeChecked();
      expect(mockedApi.getWarehouseScope).toHaveBeenCalledWith("u1");
    });

    it("guardar manda el REEMPLAZO completo de ids, no un delta", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue(["w2"]);
      mockedApi.updateUser.mockResolvedValue(USERS[0] as rbacApi.UserDetail);

      await abrirEdicionDe(user, "Ana García");
      await user.click(await screen.findByTestId("warehouse-scope-w1"));
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      // Manda LOS DOS, no solo el agregado: el endpoint reemplaza el set.
      await waitFor(() =>
        expect(mockedApi.replaceWarehouseScope).toHaveBeenCalledWith("u1", ["w2", "w1"]),
      );
    });

    it("sin nada marcado avisa que el usuario ve TODOS (default permisivo)", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue([]);

      await abrirEdicionDe(user, "Ana García");

      expect(await screen.findByTestId("warehouse-scope-empty-hint")).toBeInTheDocument();
    });

    /**
     * El corazón de la tarea: quien administra el tenant ve todo pase lo que
     * pase, así que la lista sería una promesa falsa. El estado sale de los
     * PERMISOS de los roles marcados (`roles:manage` + `users:manage`, el
     * mismo criterio que `TENANT_ADMIN_PERMISSION_CODES` usa en el API),
     * NUNCA del nombre "Admin".
     */
    it("con un rol que administra el tenant, la lista queda deshabilitada", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue([]);

      await abrirEdicionDe(user, "Beto López");

      expect(await screen.findByTestId("warehouse-scope-admin-hint")).toBeInTheDocument();
      expect(screen.getByTestId("warehouse-scope-w1")).toBeDisabled();
    });

    it("y al guardar a ese usuario NO se toca su alcance", async () => {
      const user = userEvent.setup();
      mockedApi.getWarehouseScope.mockResolvedValue([]);
      mockedApi.updateUser.mockResolvedValue(USERS[1] as rbacApi.UserDetail);

      await abrirEdicionDe(user, "Beto López");
      await user.click(await screen.findByRole("button", { name: "Guardar cambios" }));

      await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
      expect(mockedApi.replaceWarehouseScope).not.toHaveBeenCalled();
    });

    /**
     * Derivado de datos y EN VIVO: marcar el rol que da el combo de admin
     * apaga la lista en el acto, sin guardar ni recargar. Si dependiera de
     * `user.roles` (lo que vino del server), la pantalla mentiría hasta el
     * próximo refresh.
     */
    it("marcar el rol de admin apaga la lista en el acto", async () => {
      const user = userEvent.setup();
      // Este actor SÍ tiene roles:manage, así que puede marcar "Admin".
      useAuthStore
        .getState()
        .setAuth(
          "jwt-demo",
          demoUser(["users:read", "users:manage", "roles:read", "roles:manage"]),
        );
      mockedApi.getWarehouseScope.mockResolvedValue(["w1"]);

      await abrirEdicionDe(user, "Ana García");
      expect(await screen.findByTestId("warehouse-scope-w1")).toBeEnabled();

      await user.click(screen.getByLabelText("Admin"));

      expect(await screen.findByTestId("warehouse-scope-admin-hint")).toBeInTheDocument();
      expect(screen.getByTestId("warehouse-scope-w1")).toBeDisabled();
    });
  });

  /**
   * F1-RBAC: cuando el listado no carga, el aviso dice POR QUÉ. El texto
   * único —«No pudimos cargar los usuarios»— no distinguía una sesión
   * vencida de un permiso que falta ni de un servidor caído (Carlos,
   * 2026-09-04, con el negocio seis en producción).
   */
  describe("el listado que falla dice por qué", () => {
    it.each([
      [401, "Tu sesión venció. Vuelve a iniciar sesión."],
      [403, "No tienes permiso para ver esto. Pídeselo a quien administra el negocio."],
      [500, "Algo falló de nuestro lado. Intenta de nuevo en un momento."],
      [0, "No pudimos conectar con el servidor. Revisa tu conexión e intenta de nuevo."],
    ])("un %i lo explica en sus términos", async (statusCode, esperado) => {
      mockedApi.listUsers.mockRejectedValue({
        statusCode,
        message: "",
        error: "Error",
      });
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
      await renderRoute("/system/users");
      // Red y 5xx se reintentan una vez (ver `shouldRetryQuery`): el aviso
      // tarda más que un 4xx, que no se reintenta.
      expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent(esperado);
    });

    it("un 402 muestra el motivo que el backend ya tradujo", async () => {
      mockedApi.listUsers.mockRejectedValue({
        statusCode: 402,
        message: "Tu plan no incluye esta función.",
        error: "Payment Required",
      });
      useAuthStore.getState().setAuth("jwt-demo", demoUser(["users:read"]));
      await renderRoute("/system/users");
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Tu plan no incluye esta función.",
      );
    });
  });

  /**
   * F1-NAME-10 — hasta hoy el dueño podía limpiar SU segundo apellido pero un
   * admin no podía limpiar el de nadie: el DTO de `PATCH /users/:id` aceptaba
   * `.optional()` y no `.nullable()`. Una asimetría que no defendía nada.
   */
  describe("un admin también puede BORRAR el segundo apellido (F1-NAME-10)", () => {
    it("vaciar el campo manda null, no undefined — el valor viejo no sobrevive", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read"]));
      const [ana, beto] = USERS;
      if (!ana || !beto) throw new Error("fixture USERS debe tener 2 elementos");
      const conSegundo: rbacApi.UserDetail = { ...ana, secondLastName: "Luna" };
      mockedApi.listUsers.mockResolvedValue([conSegundo, beto]);
      mockedApi.updateUser.mockResolvedValue({ ...conSegundo, secondLastName: null });

      await renderRoute("/system/users");
      await screen.findByText("Ana García Luna");

      const rows = screen.getAllByRole("row");
      await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Acciones" }));
      await user.click(await screen.findByRole("menuitem", { name: "Editar" }));

      const segundo = await screen.findByLabelText("Apellido materno (opcional)");
      expect(segundo).toHaveValue("Luna");
      await user.clear(segundo);
      await user.click(screen.getByRole("button", { name: "Guardar cambios" }));

      await waitFor(() => expect(mockedApi.updateUser).toHaveBeenCalled());
      expect(mockedApi.updateUser.mock.calls[0]?.[1] ?? {}).toMatchObject({
        secondLastName: null,
      });
    });

    it("en el ALTA, en cambio, un vacío NO viaja: nadie nace con un null redundante", async () => {
      const user = userEvent.setup();
      useAuthStore
        .getState()
        // `sales:read` incluido a propósito: sin él el checkbox del rol «Cajero»
        // nace DESHABILITADO — no se puede asignar un rol con permisos que uno
        // mismo no tiene.
        .setAuth("jwt-demo", demoUser(["users:read", "users:manage", "roles:read", "sales:read"]));
      mockedApi.listUsers.mockResolvedValue(USERS);
      mockedApi.createUser.mockResolvedValue(USERS[0] as rbacApi.UserDetail);

      await renderRoute("/system/users");
      await screen.findByText("Ana García");

      await user.click(screen.getByRole("button", { name: "Nuevo usuario" }));
      await user.type(screen.getByLabelText("Email"), "nueva@acme.mx");
      await user.type(screen.getByLabelText("Nombre"), "Rosa");
      await user.type(screen.getByLabelText("Apellido paterno"), "Vega");
      await user.click(screen.getByRole("checkbox", { name: "Cajero" }));
      await user.click(screen.getByRole("button", { name: "Crear usuario" }));

      await waitFor(() => expect(mockedApi.createUser).toHaveBeenCalled());
      expect(mockedApi.createUser.mock.calls[0]?.[0] ?? {}).not.toHaveProperty("secondLastName");
    });
  });
});
