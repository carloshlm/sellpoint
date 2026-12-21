import { ExecutionContext, Logger, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { TokenVerificationError } from "../services/token.service";
import { JwtAuthGuard } from "./jwt-auth.guard";

function buildContext(headers: Record<string, string | undefined> = {}): {
  context: ExecutionContext;
  request: { headers: Record<string, string | undefined>; user?: unknown };
} {
  const request = { headers, user: undefined as unknown };
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;

  return { context, request };
}

describe("JwtAuthGuard", () => {
  const validPayload = {
    sub: "user-1",
    tenantId: "tenant-1",
    permissions: ["sales:create"],
    locale: "es" as const,
    iss: "sellpoint-api",
    aud: "sellpoint-app",
    iat: 1_000_000,
    exp: 1_000_900,
  };

  function buildGuard(overrides?: {
    isPublic?: boolean;
    mget?: (...keys: string[]) => Promise<(string | null)[]>;
    payload?: Record<string, unknown>;
  }) {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(overrides?.isPublic ?? false),
    } as unknown as Reflector;
    const tokenService = {
      verifyAccessToken: jest.fn().mockReturnValue({ ...validPayload, ...overrides?.payload }),
    };
    const redis = {
      mget: jest.fn(
        overrides?.mget ??
          ((...keys: string[]): Promise<(string | null)[]> =>
            Promise.resolve(keys.map(() => null))),
      ),
    };
    const guard = new JwtAuthGuard(reflector, tokenService as never, redis as never);
    return { guard, reflector, tokenService, redis };
  }

  it("@Public() salta la verificación y NO llama a Redis", async () => {
    const { guard, redis, tokenService } = buildGuard({ isPublic: true });
    const { context } = buildContext();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(redis.mget).not.toHaveBeenCalled();
    expect(tokenService.verifyAccessToken).not.toHaveBeenCalled();
  });

  it("sin header Authorization → 401", async () => {
    const { guard } = buildGuard();
    const { context } = buildContext();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("header Authorization sin prefijo Bearer → 401", async () => {
    const { guard } = buildGuard();
    const { context } = buildContext({ authorization: "Token abc123" });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("token inválido (TokenVerificationError) → 401", async () => {
    const { guard, tokenService } = buildGuard();
    tokenService.verifyAccessToken.mockImplementation(() => {
      throw new TokenVerificationError("firma inválida");
    });
    const { context } = buildContext({ authorization: "Bearer token-malo" });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("token con iat anterior al epoch de permisos → 401 auth.token_stale", async () => {
    const { guard } = buildGuard({
      mget: () => Promise.resolve([String(validPayload.iat + 1), null]),
    });
    const { context } = buildContext({ authorization: "Bearer token-valido" });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { message: "auth.token_stale" },
    });
  });

  it("token con iat posterior a ambos epochs → pasa y adjunta req.user", async () => {
    const { guard } = buildGuard({
      mget: () => Promise.resolve([String(validPayload.iat - 100), String(validPayload.iat - 50)]),
    });
    const { context, request } = buildContext({ authorization: "Bearer token-valido" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: validPayload.sub,
      tenantId: validPayload.tenantId,
      permissions: validPayload.permissions,
      locale: validPayload.locale,
    });
  });

  it("Redis caído → fail-open (pasa) y loguea WARN", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const { guard } = buildGuard({
      mget: () => Promise.reject(new Error("ECONNREFUSED")),
    });
    const { context } = buildContext({ authorization: "Bearer token-valido" });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  describe("token de «Ver como este usuario»", () => {
    const viewAs = { adminId: "admin-1", adminTenantId: "tenant-admin" };

    it("adjunta quién mira y hasta cuándo", async () => {
      const { guard } = buildGuard({ payload: { viewAs } });
      const { context, request } = buildContext({ authorization: "Bearer token-valido" });

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toEqual({
        userId: validPayload.sub,
        tenantId: validPayload.tenantId,
        permissions: validPayload.permissions,
        locale: validPayload.locale,
        viewAs: { ...viewAs, expiresAt: new Date(validPayload.exp * 1000).toISOString() },
      });
    });

    it("también lo adjunta en una ruta pública: así el candado de solo lectura lo ve", async () => {
      const { guard } = buildGuard({ isPublic: true, payload: { viewAs } });
      const { context, request } = buildContext({ authorization: "Bearer token-valido" });

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toMatchObject({ viewAs: { adminId: "admin-1" } });
    });

    it.each([
      ["el operador", "perm-epoch:admin-1"],
      ["el negocio del operador", "perm-epoch:tenant-admin"],
      ["el usuario visto", "perm-epoch:user-1"],
      ["el negocio visto", "perm-epoch:tenant-1"],
    ])("si a %s se le corta la sesión, la vista también se corta", async (_quien, clave) => {
      const { guard } = buildGuard({
        payload: { viewAs },
        mget: (...keys) =>
          Promise.resolve(keys.map((k) => (k === clave ? String(validPayload.iat + 1) : null))),
      });
      const { context } = buildContext({ authorization: "Bearer token-valido" });

      await expect(guard.canActivate(context)).rejects.toMatchObject({
        response: { message: "auth.token_stale" },
      });
    });
  });
});
