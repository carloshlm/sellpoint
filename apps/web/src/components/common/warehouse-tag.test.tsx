import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";
import { buildTenantBlock } from "@/test/tenant-fixture";
import { WarehouseTag } from "./warehouse-tag";

/**
 * F10-BRANCHTAG (Carlos, 2026-12-25) — la etiqueta que dice en qué sucursal se
 * está trabajando: la misma en todas las pantallas que venden, registran o
 * mueven mercancía. En ámbar si no es la asignada de la persona.
 */
function renderTag(opts: { several?: boolean; assigned?: string | null } = {}) {
  useAuthStore.getState().setAuth(
    "jwt-demo",
    buildAuthUser({
      defaultWarehouseId: opts.assigned === undefined ? "w1" : opts.assigned,
      tenant: buildTenantBlock({ hasMultipleWarehouses: opts.several ?? true }),
    }),
  );
  render(
    <I18nextProvider i18n={createI18n()}>
      <WarehouseTag warehouse={{ id: "w1", name: "Almacén Central" }} />
    </I18nextProvider>,
  );
}

afterEach(() => useAuthStore.getState().clearAuth());

describe("WarehouseTag (F10-BRANCHTAG)", () => {
  it("nombra la sucursal, y un lector de pantalla oye qué es ese nombre", () => {
    renderTag();
    const tag = screen.getByTestId("warehouse-tag");
    expect(tag).toHaveTextContent("Sucursal: Almacén Central");
    expect(tag).not.toHaveTextContent("no es tu sucursal");
    expect(tag).toHaveAttribute("data-other", "false");
  });

  it("si no es la asignada, lo dice con palabras y no solo con el color", () => {
    renderTag({ assigned: "w2" });
    const tag = screen.getByTestId("warehouse-tag");
    expect(tag).toHaveTextContent("Almacén Central · no es tu sucursal");
    expect(tag).toHaveAttribute("data-other", "true");
  });

  it("quien no tiene sucursal asignada no recibe el aviso: ninguna es «la suya»", () => {
    renderTag({ assigned: null });
    expect(screen.getByTestId("warehouse-tag")).not.toHaveTextContent("no es tu sucursal");
  });

  it("con una sola sucursal no se pinta: no hay cómo equivocarse", () => {
    renderTag({ several: false });
    expect(screen.queryByTestId("warehouse-tag")).not.toBeInTheDocument();
  });
});
