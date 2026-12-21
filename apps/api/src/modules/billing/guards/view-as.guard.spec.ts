import type { ExecutionContext } from "@nestjs/common";
import { REQUIRES_MODULE_KEY } from "../decorators/requires-module.decorator";
import { ViewAsGuard } from "./view-as.guard";

/**
 * «Ver como este usuario» (2026-12-20): el candado de solo lectura. No usa los
 * permisos del rol ni el plan del negocio: con el token de la vista, cualquier
 * método que no sea de lectura se rechaza, en TODAS las rutas.
 */
const ADMIN_ID = "22222222-2222-2222-2222-222222222222";
const ADMIN_TENANT = "11111111-1111-1111-1111-111111111111";

describe("ViewAsGuard (solo lectura)", () => {
  let metadata: Record<string, unknown>;
  let tx: { user: { findUnique: jest.Mock } };
  let prisma: { withTenantContext: jest.Mock };
  let guard: ViewAsGuard;

  const persona = { userId: "user-1", tenantId: "tenant-1", permissions: [], locale: "es" };
  const vista = {
    ...persona,
    viewAs: {
      adminId: ADMIN_ID,
      adminTenantId: ADMIN_TENANT,
      expiresAt: "2026-12-20T12:00:00.000Z",
    },
  };

  const contexto = (method: string, user?: unknown): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ method, user }) }),
    }) as unknown as ExecutionContext;

  const operador = (extra: Record<string, unknown> = {}) => ({
    isPlatformAdmin: true,
    email: "carlos@sellpointy.com",
    status: "active",
    emailVerifiedAt: new Date(),
    ...extra,
  });

  beforeEach(() => {
    metadata = {};
    tx = { user: { findUnique: jest.fn().mockResolvedValue(operador()) } };
    prisma = {
      withTenantContext: jest.fn((_tenantId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const reflector = { getAllAndOverride: jest.fn((key: string) => metadata[key]) };
    const config = { get: jest.fn().mockReturnValue("carlos@sellpointy.com") };
    guard = new ViewAsGuard(reflector as never, prisma as never, config as never);
  });

  it.each([undefined, persona])(
    "una sesión normal o anónima pasa sin consultar nada",
    async (user) => {
      await expect(guard.canActivate(contexto("POST", user))).resolves.toBe(true);
      expect(prisma.withTenantContext).not.toHaveBeenCalled();
    },
  );

  it.each(["GET", "HEAD", "OPTIONS"])("la vista puede leer con %s", async (method) => {
    await expect(guard.canActivate(contexto(method, vista))).resolves.toBe(true);
  });

  // Lista de lo permitido, no de lo prohibido: un método nuevo nace rechazado.
  it.each(["POST", "PUT", "PATCH", "DELETE", "PURGE", ""])(
    "la vista no puede escribir con «%s» → 403",
    async (method) => {
      await expect(guard.canActivate(contexto(method, vista))).rejects.toMatchObject({
        status: 403,
        response: { message: "auth.view_as_read_only" },
      });
    },
  );

  it("el módulo del Consultorio queda fuera, aunque sea una lectura → 403", async () => {
    metadata[REQUIRES_MODULE_KEY] = "medical_clinic";

    await expect(guard.canActivate(contexto("GET", vista))).rejects.toMatchObject({
      status: 403,
      response: { message: "auth.view_as_module_blocked" },
    });
    await expect(guard.canActivate(contexto("GET", persona))).resolves.toBe(true);
  });

  it("otro módulo sí se puede ver", async () => {
    metadata[REQUIRES_MODULE_KEY] = "restaurant";

    await expect(guard.canActivate(contexto("GET", vista))).resolves.toBe(true);
  });

  it.each([
    ["ya no es administrador de plataforma", { isPlatformAdmin: false }],
    ["su correo salió de la lista", { email: "otro@example.com" }],
    ["está suspendido", { status: "suspended" }],
    ["no tiene el correo verificado", { emailVerifiedAt: null }],
  ])("si el operador %s, la vista termina → 401", async (_caso, cambio) => {
    tx.user.findUnique.mockResolvedValue(operador(cambio));

    await expect(guard.canActivate(contexto("GET", vista))).rejects.toMatchObject({
      status: 401,
      response: { message: "auth.view_as_ended" },
    });
    expect(prisma.withTenantContext).toHaveBeenCalledWith(ADMIN_TENANT, expect.any(Function));
    expect(tx.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ADMIN_ID } }),
    );
  });
});
