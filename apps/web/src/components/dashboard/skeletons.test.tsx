import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it } from "vitest";
import { PaymentDonutFallback, SalesChartsFallback } from "@/components/dashboard/skeletons";
import { createI18n } from "@/i18n";
import { AdminTenantScopeProvider } from "@/lib/admin/scope";
import { useAuthStore } from "@/stores/auth.store";
import { buildAuthUser } from "@/test/auth-fixture";

/**
 * El `fallback` del `Suspense` de las dos gráficas perezosas se pinta ANTES
 * que la tarjeta: mientras baja el código de recharts, nadie ha revisado
 * todavía el permiso. Por eso el esqueleto de respaldo repite la guarda de su
 * tarjeta — quien no va a ver la gráfica tampoco ve su silueta.
 */
const RESPALDOS = [
  { nombre: "las gráficas de ventas", Respaldo: SalesChartsFallback, id: "sales-charts-skeleton" },
  { nombre: "el donut de pagos", Respaldo: PaymentDonutFallback, id: "payment-donut-skeleton" },
] as const;

function conPermisos(permissions: string[]) {
  useAuthStore.getState().setAuth("jwt-demo", buildAuthUser({ permissions }));
}

function renderRespaldo(contenido: ReactNode) {
  return render(<I18nextProvider i18n={createI18n()}>{contenido}</I18nextProvider>);
}

afterEach(() => {
  useAuthStore.getState().clearAuth();
});

for (const { nombre, Respaldo, id } of RESPALDOS) {
  describe(`el respaldo de ${nombre} mientras baja su código`, () => {
    it("con reports:read pinta el esqueleto, ocupado y con «Cargando…» para el lector", () => {
      conPermisos(["reports:read"]);
      renderRespaldo(<Respaldo />);

      const esqueleto = screen.getByTestId(id);
      expect(esqueleto).toHaveAttribute("aria-busy", "true");
      expect(within(esqueleto).getByText("Cargando…")).toHaveClass("sr-only");
      // Uno por tarjeta, sin `role="status"`: seis tarjetas no anuncian seis veces.
      expect(within(esqueleto).queryByRole("status")).not.toBeInTheDocument();
    });

    it("sin reports:read no pinta nada", () => {
      conPermisos(["inventory:read", "pos:sell"]);
      const { container } = renderRespaldo(<Respaldo />);

      expect(container).toBeEmptyDOMElement();
    });

    it("en el expediente del backoffice, que fuerza el permiso, sí lo pinta", () => {
      conPermisos([]);
      renderRespaldo(
        <AdminTenantScopeProvider tenantId="tenant-ajeno" currency="MXN" timezone="America/Toronto">
          <Respaldo />
        </AdminTenantScopeProvider>,
      );

      expect(screen.getByTestId(id)).toHaveAttribute("aria-busy", "true");
    });
  });
}
