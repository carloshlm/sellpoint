import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { lookup } from "./api";

vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }));

/**
 * F10-VARIANT-14 — la caja pide dejar fuera las variantes de los modelos
 * (`groupModels`) solo cuando muestra arriba el renglón del modelo. Sin la
 * marca, la búsqueda viaja como siempre.
 */
describe("lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.get).mockResolvedValue({
      data: { warehouseId: "w1", exact: false, items: [] },
    });
  });

  it("con groupModels manda groupModels=true", async () => {
    await lookup("Runner", undefined, { groupModels: true });

    expect(api.get).toHaveBeenCalledWith("/pos/lookup", {
      params: { q: "Runner", groupModels: "true" },
    });
  });

  it("sin la marca, o con ella apagada, la consulta es la de siempre", async () => {
    await lookup("Runner", "w1");
    expect(api.get).toHaveBeenLastCalledWith("/pos/lookup", {
      params: { q: "Runner", warehouseId: "w1" },
    });

    await lookup("Runner", undefined, { groupModels: false });
    expect(api.get).toHaveBeenLastCalledWith("/pos/lookup", { params: { q: "Runner" } });
  });
});
