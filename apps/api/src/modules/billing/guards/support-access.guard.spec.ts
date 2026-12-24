import type { ExecutionContext } from "@nestjs/common";
import { REQUIRES_MODULE_KEY } from "../decorators/requires-module.decorator";
import { SupportAccessGuard } from "./support-access.guard";

/**
 * El usuario con el que SellPointy da soporte no abre el Consultorio, aunque su
 * rol se lo permita: los términos (A9) dicen que nuestro personal no consulta
 * expedientes.
 */
describe("SupportAccessGuard (soporte sin expedientes)", () => {
  let metadata: Record<string, unknown>;
  let tx: { user: { findUnique: jest.Mock } };
  let prisma: { withTenantContext: jest.Mock };
  let guard: SupportAccessGuard;

  const person = { userId: "user-1", tenantId: "tenant-1", permissions: [], locale: "es" };

  const context = (user?: unknown): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    metadata = {};
    tx = { user: { findUnique: jest.fn().mockResolvedValue({ isSupport: true }) } };
    prisma = {
      withTenantContext: jest.fn((_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const reflector = { getAllAndOverride: jest.fn((key: string) => metadata[key]) };
    guard = new SupportAccessGuard(reflector as never, prisma as never);
  });

  it.each([undefined, "restaurant", "reception"])(
    "en una ruta con módulo «%s» pasa sin consultar nada",
    async (moduleKey) => {
      metadata[REQUIRES_MODULE_KEY] = moduleKey;

      await expect(guard.canActivate(context(person))).resolves.toBe(true);
      expect(prisma.withTenantContext).not.toHaveBeenCalled();
    },
  );

  it("soporte en el Consultorio → 403, y lo pregunta en su propio negocio", async () => {
    metadata[REQUIRES_MODULE_KEY] = "medical_clinic";

    await expect(guard.canActivate(context(person))).rejects.toMatchObject({
      status: 403,
      response: { message: "auth.support_module_blocked" },
    });
    expect(prisma.withTenantContext).toHaveBeenCalledWith("tenant-1", expect.any(Function));
    expect(tx.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" } }),
    );
  });

  it("la gente del negocio entra al Consultorio", async () => {
    metadata[REQUIRES_MODULE_KEY] = "medical_clinic";
    tx.user.findUnique.mockResolvedValue({ isSupport: false });

    await expect(guard.canActivate(context(person))).resolves.toBe(true);
  });

  // Sin fila no se sabe quién es: un expediente no se abre por la duda.
  it("si el usuario ya no existe → 403", async () => {
    metadata[REQUIRES_MODULE_KEY] = "medical_clinic";
    tx.user.findUnique.mockResolvedValue(null);

    await expect(guard.canActivate(context(person))).rejects.toMatchObject({ status: 403 });
  });
});
