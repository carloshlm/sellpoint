import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import * as rbacApi from "@/lib/rbac/api";
import * as signInsApi from "@/lib/sign-ins/api";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

vi.mock("@/lib/sign-ins/api", () => ({ getSignIns: vi.fn() }));
vi.mock("@/lib/rbac/api", () => ({ listUsers: vi.fn() }));

const mocked = vi.mocked(signInsApi);

const LUIS = { id: "luis", name: "Luis Mora", email: "luis@example.com", isSupport: false };

const signIn = (id: string, overrides: Partial<signInsApi.SignIn> = {}): signInsApi.SignIn => ({
  id,
  at: "2026-12-24T18:30:00.000Z",
  user: LUIS,
  result: "entered",
  secondStep: null,
  browser: "Chrome",
  os: "Windows",
  deviceName: null,
  ip: "189.203.0.1",
  country: "MX",
  ...overrides,
});

const page = (rows: signInsApi.SignIn[], total = rows.length): signInsApi.SignInPage => ({
  rows,
  total,
  page: 1,
  pageSize: 20,
});

async function open({
  permissions = ["users:read", "users:manage"],
  modules = ["sign_in_history" as const],
}: {
  permissions?: string[];
  modules?: "sign_in_history"[];
} = {}) {
  const subscription = { ...buildAuthUser().subscription, modules };
  useAuthStore.getState().setAuth("jwt-demo", buildAuthUser({ permissions, subscription }));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/system/sign-ins"] }),
  });
  await router.load();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return userEvent.setup();
}

const lastFilters = () => mocked.getSignIns.mock.lastCall?.[0];
const navLink = () => screen.queryByRole("link", { name: "Inicios de sesión" });

describe("Sistema → Inicios de sesión (F10-SIGNINS)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().clearAuth();
    mocked.getSignIns.mockResolvedValue(page([signIn("s1")]));
    vi.mocked(rbacApi.listUsers).mockResolvedValue([
      { id: "luis", firstName: "Luis", lastName: "Mora" } as rbacApi.UserDetail,
    ]);
  });

  it("dice quién entró, cuándo en la hora del negocio, desde qué equipo, país e IP", async () => {
    mocked.getSignIns.mockResolvedValue(
      page([signIn("s1", { deviceName: "Caja 1", secondStep: "passkey" })]),
    );
    await open();
    const row = await screen.findByTestId("sign-in-s1");
    const cells = within(row)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells).toEqual([
      // 18:30 UTC es 12:30 en la Ciudad de México.
      expect.stringMatching(/^24\/12\/26 12:30$/),
      "Luis Moraluis@example.com",
      "EntróCon passkey",
      "Caja 1Windows",
      "Chrome",
      "México",
      "189.203.0.1",
    ]);
    expect(navLink()).toBeInTheDocument();
  });

  it("si alguien acertó la contraseña y no entró, lo dice", async () => {
    mocked.getSignIns.mockResolvedValue(
      page([
        signIn("s1", { result: "device_not_authorized" }),
        signIn("s2", { result: "passkey_pending" }),
        signIn("s3", { result: "wrong_password" }),
      ]),
    );
    await open();
    expect(await screen.findByTestId("sign-in-s1")).toHaveTextContent(
      "Equipo sin autorizarLa contraseña era correcta",
    );
    expect(screen.getByTestId("sign-in-s2")).toHaveTextContent(
      "No confirmó su passkeyLa contraseña era correcta",
    );
    expect(screen.getByTestId("sign-in-s3")).toHaveTextContent("Contraseña incorrecta");
    expect(screen.getByTestId("sign-in-s3")).not.toHaveTextContent("era correcta");
  });

  it("lo que no se sabe va con una raya, sin inventar", async () => {
    mocked.getSignIns.mockResolvedValue(
      page([signIn("s1", { browser: null, os: null, ip: null, country: null })]),
    );
    await open();
    const cells = within(await screen.findByTestId("sign-in-s1")).getAllByRole("cell");
    expect(cells.slice(3).map((cell) => cell.textContent)).toEqual(["—", "—", "—", "—"]);
  });

  it("filtra por fecha, usuario y resultado, y vuelve a la primera página", async () => {
    mocked.getSignIns.mockResolvedValue(page([signIn("s1")], 45));
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "Siguiente" }));
    await waitFor(() => expect(lastFilters()).toEqual({ page: 2 }));

    await user.selectOptions(await screen.findByLabelText("Usuario"), "Luis Mora");
    await waitFor(() => expect(lastFilters()).toEqual({ page: 1, userId: "luis" }));

    await user.selectOptions(screen.getByLabelText("Resultado"), "No entró");
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "2026-12-24" } });
    await waitFor(() =>
      expect(lastFilters()).toEqual({
        page: 1,
        userId: "luis",
        result: "refused",
        from: "2026-12-01",
        to: "2026-12-24",
      }),
    );

    await user.selectOptions(screen.getByLabelText("Usuario"), "Todos");
    await waitFor(() => expect(lastFilters()).not.toHaveProperty("userId"));
  });

  it("sin nada que mostrar, lo dice", async () => {
    mocked.getSignIns.mockResolvedValue(page([]));
    await open();
    expect(
      await screen.findByText("No hay inicios de sesión con estos filtros."),
    ).toBeInTheDocument();
  });

  it("al pie dice que no incluye a soporte, haya o no renglones, y el filtro no lo ofrece", async () => {
    mocked.getSignIns.mockResolvedValue(page([]));
    vi.mocked(rbacApi.listUsers).mockResolvedValue([
      { id: "luis", firstName: "Luis", lastName: "Mora", isSupport: false },
      { id: "soporte", firstName: "Sellpointy", lastName: "Soporte", isSupport: true },
    ] as rbacApi.UserDetail[]);
    await open();
    expect(
      await screen.findByText("No incluye los accesos del soporte de SellPointy."),
    ).toBeInTheDocument();
    const people = await screen.findByLabelText("Usuario");
    await within(people).findByRole("option", { name: "Luis Mora" });
    expect(within(people).queryByRole("option", { name: /Soporte/ })).not.toBeInTheDocument();
  });

  it("sin el módulo dice desde qué plan está, no pide nada y no sale en el menú", async () => {
    await open({ modules: [] });
    expect(await screen.findByTestId("sign-ins-gate")).toHaveTextContent("desde el plan Plus");
    expect(mocked.getSignIns).not.toHaveBeenCalled();
    expect(navLink()).not.toBeInTheDocument();
  });

  it("sin administrar usuarios no la ve ni la pide", async () => {
    await open({ permissions: ["users:read"] });
    await waitFor(() => expect(navLink()).not.toBeInTheDocument());
    expect(mocked.getSignIns).not.toHaveBeenCalled();
  });
});
