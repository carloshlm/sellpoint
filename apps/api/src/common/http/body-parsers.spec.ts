import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  PayloadTooLargeException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.tokens";
import { TokenService, TokenVerificationError } from "../../modules/auth/services/token.service";
import { applyBodyParsers, isFileUploadRequest, translateParserError } from "./body-parsers";

/**
 * F10-SEC2-28 — la puerta de las rutas de archivo revisa la sesión igual que
 * `JwtAuthGuard` (firma y época de revocación) ANTES de leer el cuerpo, y los
 * errores del parser que eran 500 salen con su 413 o 415.
 */
describe("applyBodyParsers — la puerta de las rutas de archivo", () => {
  const AHORA = Math.floor(Date.now() / 1000);

  function montar(redis: { mget: jest.Mock }) {
    const tokens = {
      verifyAccessToken: jest.fn((token: string) => {
        if (token !== "bueno") {
          throw new TokenVerificationError("firma inválida");
        }
        return {
          sub: "user-1",
          tenantId: "tenant-1",
          iat: AHORA - 60,
          permissions: [],
          locale: "es",
        };
      }),
    };
    const providers = new Map<unknown, unknown>([
      [TokenService, tokens],
      [REDIS_CLIENT, redis],
      [Reflector, new Reflector()],
    ]);
    const middlewares: RequestHandler[] = [];
    const app = {
      get: (token: unknown) => providers.get(token),
      use: (handler: RequestHandler) => {
        middlewares.push(handler);
      },
    } as unknown as NestExpressApplication;
    applyBodyParsers(app);
    const gate = middlewares[0] as RequestHandler;
    return { gate, tokens, middlewares };
  }

  /** Pasa una petición por la puerta y devuelve con qué llamó a `next`. */
  function pasar(gate: RequestHandler, req: Partial<Request>): Promise<unknown> {
    return new Promise((resolve) => {
      const next: NextFunction = (error?: unknown) => resolve(error);
      gate(
        { method: "POST", path: "/products/import", headers: {}, ...req } as Request,
        {} as Response,
        next,
      );
    });
  }

  const conToken = (token: string): Partial<Request> => ({
    headers: { authorization: `Bearer ${token}` },
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("un token de una sesión revocada (época posterior a su emisión) responde 401 auth.token_stale", async () => {
    const redis = { mget: jest.fn().mockResolvedValue([String(AHORA), null]) };
    const { gate } = montar(redis);

    const error = await pasar(gate, conToken("bueno"));

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      message: "auth.token_stale",
    });
    expect(redis.mget).toHaveBeenCalledWith("perm-epoch:tenant-1", "perm-epoch:user-1");
  });

  it("revisa también la época del USUARIO (suspendido o cambió su contraseña)", async () => {
    const redis = { mget: jest.fn().mockResolvedValue([null, String(AHORA)]) };
    const { gate } = montar(redis);

    const error = await pasar(gate, conToken("bueno"));

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      message: "auth.token_stale",
    });
  });

  it("con Redis caído deja pasar, igual que el guard (degrada a la vigencia del token) y lo avisa", async () => {
    const aviso = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const redis = { mget: jest.fn().mockRejectedValue(new Error("Connection is closed.")) };
    const { gate } = montar(redis);

    const error = await pasar(gate, conToken("bueno"));

    // Sin error: siguió al parser de archivos, que sin cuerpo no lee nada.
    expect(error).toBeUndefined();
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("fail-open"));
  });

  it("una sesión vigente pasa al parser de archivos", async () => {
    const redis = { mget: jest.fn().mockResolvedValue([String(AHORA - 3600), null]) };
    const { gate } = montar(redis);

    expect(await pasar(gate, conToken("bueno"))).toBeUndefined();
  });

  it("no le escribe `req.user` a la petición: eso le toca solo al guard de la ruta", async () => {
    const redis = { mget: jest.fn().mockResolvedValue([null, null]) };
    const { gate } = montar(redis);
    const req = { method: "POST", path: "/products/import", ...conToken("bueno") } as Request & {
      user?: unknown;
    };

    await new Promise<void>((resolve) => {
      gate(req, {} as Response, () => resolve());
    });

    expect(req.user).toBeUndefined();
  });

  it("lo de antes sigue igual: sin token, 401 auth.missing_token; con uno inválido, 401 auth.invalid_token", async () => {
    const redis = { mget: jest.fn().mockResolvedValue([null, null]) };
    const { gate } = montar(redis);

    const sinToken = await pasar(gate, {});
    expect((sinToken as UnauthorizedException).getResponse()).toMatchObject({
      message: "auth.missing_token",
    });

    const malo = await pasar(gate, conToken("malo"));
    expect((malo as UnauthorizedException).getResponse()).toMatchObject({
      message: "auth.invalid_token",
    });
    expect(redis.mget).not.toHaveBeenCalled();
  });

  it("una ruta que no es de archivo no pasa por la revisión", async () => {
    const redis = { mget: jest.fn() };
    const { gate, tokens } = montar(redis);

    expect(await pasar(gate, { method: "GET", path: "/products" })).toBeUndefined();
    expect(tokens.verifyAccessToken).not.toHaveBeenCalled();
    expect(redis.mget).not.toHaveBeenCalled();
  });

  it("registra la puerta, el JSON general y el urlencoded, con los nombres que Nest reconoce", () => {
    const { middlewares } = montar({ mget: jest.fn() });
    expect(middlewares.map((m) => m.name)).toEqual(["gate", "jsonParser", "urlencodedParser"]);
  });
});

describe("translateParserError — los errores del parser con su código", () => {
  /** Un parser falso que termina con el error dado. */
  const parserQueFalla =
    (error: unknown): RequestHandler =>
    (_req, _res, next) =>
      next(error);

  function traducir(error: unknown): unknown {
    let recibido: unknown = "sin llamar";
    translateParserError(parserQueFalla(error), "jsonParser")(
      {} as Request,
      {} as Response,
      (e?: unknown) => {
        recibido = e;
      },
    );
    return recibido;
  }

  const httpError = (status: number, type: string) =>
    Object.assign(new Error(type), { status, statusCode: status, type, expose: true });

  it.each([
    ["entity.too.large", 413],
    ["parameters.too.many", 413],
  ])("%s → 413 errors.payload_too_large", (type, status) => {
    const error = traducir(httpError(status, type));
    expect(error).toBeInstanceOf(PayloadTooLargeException);
    expect((error as HttpException).getResponse()).toMatchObject({
      message: "errors.payload_too_large",
    });
  });

  it("una compresión desconocida → 415 errors.unsupported_content_encoding", () => {
    const error = traducir(httpError(415, "encoding.unsupported"));
    expect(error).toBeInstanceOf(UnsupportedMediaTypeException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    expect((error as HttpException).getResponse()).toMatchObject({
      message: "errors.unsupported_content_encoding",
    });
  });

  it("una codificación de texto no soportada → 415 errors.unsupported_charset", () => {
    const error = traducir(httpError(415, "charset.unsupported"));
    expect(error).toBeInstanceOf(UnsupportedMediaTypeException);
    expect((error as HttpException).getResponse()).toMatchObject({
      message: "errors.unsupported_charset",
    });
  });

  it.each([
    ["un formulario anidado de más", "querystring.parse.rangeError"],
    ["un tamaño declarado que no cuadra", "request.size.invalid"],
    ["una compresión rota (error de zlib, sin tipo)", undefined],
  ])("%s → 400 errors.invalid_request_body, no un 500", (_caso, type) => {
    const error = traducir(
      Object.assign(new Error("x"), { status: 400, statusCode: 400, type, expose: true }),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as HttpException).getResponse()).toMatchObject({
      message: "errors.invalid_request_body",
    });
  });

  it("lo de antes sigue igual: un JSON malformado (SyntaxError), una petición cortada y los errores que no son 400 pasan tal cual", () => {
    const sintaxis = Object.assign(new SyntaxError("Unexpected token"), {
      status: 400,
      type: "entity.parse.failed",
    });
    expect(traducir(sintaxis)).toBe(sintaxis);
    const otro = httpError(400, "request.aborted");
    expect(traducir(otro)).toBe(otro);
    const ajeno = new Error("no es del parser");
    expect(traducir(ajeno)).toBe(ajeno);
    expect(traducir(undefined)).toBeUndefined();
  });

  it("conserva el nombre que se le pide, para que Nest no registre el suyo", () => {
    expect(translateParserError(parserQueFalla(undefined), "urlencodedParser").name).toBe(
      "urlencodedParser",
    );
  });
});

describe("isFileUploadRequest (comportamiento previo)", () => {
  it("POST …/import y el PUT del logo son de archivo; lo demás no", () => {
    expect(isFileUploadRequest("POST", "/products/import")).toBe(true);
    expect(isFileUploadRequest("POST", "/inventory/documents/x/lines/import/")).toBe(true);
    expect(isFileUploadRequest("PUT", "/tenants/me/ticket-settings/logo")).toBe(true);
    expect(isFileUploadRequest("POST", "/products")).toBe(false);
    expect(isFileUploadRequest("GET", "/products/import")).toBe(false);
  });
});
