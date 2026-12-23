import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { api } from "@/lib/api";
import { __resetSessionBootstrapForTests } from "@/lib/auth/session-bootstrap";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

/** F10-PASSKEY-05 — entrar desde un equipo que el administrador no ha autorizado. */
const postSpy = vi.spyOn(api, "post");
let loginResponses: unknown[];

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.getState().clearAuth();
  __resetSessionBootstrapForTests();
  postSpy.mockImplementation(async (url) => {
    if (url === "/auth/login") return { data: loginResponses.shift() };
    throw { statusCode: 401, message: "", error: "Unauthorized" };
  });
});

it("enseña el código sin abrir sesión, y al volver conserva el correo y no la contraseña", async () => {
  loginResponses = [
    { deviceApprovalRequired: true, code: "0427" },
    { accessToken: "jwt-nuevo", expiresIn: 900, user: buildAuthUser() },
  ];
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/login"] }),
  });
  await router.load();
  const queryClient = createQueryClient();
  render(
    <I18nextProvider i18n={createI18n()}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email"), "luis@acme.mx");
  await user.type(screen.getByLabelText("Contraseña"), "una password larga");
  await user.click(screen.getByRole("button", { name: "Entrar" }));

  expect(await screen.findByText("Este equipo necesita autorización")).toBeInTheDocument();
  expect(screen.getByTestId("device-code")).toHaveTextContent("0427");
  expect(screen.getByText(/^luis@acme\.mx solo puede entrar/)).toBeInTheDocument();
  expect(useAuthStore.getState().accessToken).toBeNull();
  // Tampoco queda en la memoria de la pestaña, que en una caja compartida sigue abierta.
  await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));

  await user.click(screen.getByRole("button", { name: "Volver a entrar" }));
  expect(await screen.findByLabelText("Email")).toHaveValue("luis@acme.mx");
  expect(screen.getByLabelText("Contraseña")).toHaveValue("");

  await user.type(screen.getByLabelText("Contraseña"), "una password larga");
  await user.click(screen.getByRole("button", { name: "Entrar" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
});
