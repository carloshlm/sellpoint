import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import {
  createExpenseCategory,
  listExpenseCategoryRoles,
  updateExpenseCategory,
} from "./categories-api";

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

/**
 * F10-CASHCAT bloque 2 — quién ve cada motivo en la caja. Los roles para
 * elegir vienen de `GET /expenses/categories/roles` (con `expenses:manage`,
 * sin `roles:read`), y el alta y la edición mandan la marca y la lista tal
 * como las armó la pantalla.
 */
describe("el cliente de categorías y sus roles de la caja", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("los roles del negocio salen de GET /expenses/categories/roles", async () => {
    const roles = [
      { id: "rol-admin", name: "Administrador" },
      { id: "rol-cajero", name: "Cajero" },
    ];
    vi.mocked(api.get).mockResolvedValue({ data: roles });

    expect(await listExpenseCategoryRoles()).toEqual(roles);
    expect(api.get).toHaveBeenCalledWith("/expenses/categories/roles");
  });

  it("el alta y la edición mandan cashboxAllRoles y cashboxRoleIds sin tocarlos", async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { id: "c9" } });
    vi.mocked(api.patch).mockResolvedValue({ data: { id: "c9" } });

    await createExpenseCategory({
      name: "Retiro del socio",
      kind: "cash_out",
      cashboxEnabled: true,
      cashboxAllRoles: false,
      cashboxRoleIds: ["rol-admin"],
    });
    expect(api.post).toHaveBeenCalledWith("/expenses/categories", {
      name: "Retiro del socio",
      kind: "cash_out",
      cashboxEnabled: true,
      cashboxAllRoles: false,
      cashboxRoleIds: ["rol-admin"],
    });

    await updateExpenseCategory("c9", { cashboxAllRoles: true });
    expect(api.patch).toHaveBeenCalledWith("/expenses/categories/c9", { cashboxAllRoles: true });
  });
});
