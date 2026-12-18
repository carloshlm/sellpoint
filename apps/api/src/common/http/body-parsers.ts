import { createRequire } from "node:module";
import { PayloadTooLargeException, UnauthorizedException } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { TokenService } from "../../modules/auth/services/token.service";
import { FILE_BODY_LIMIT, JSON_BODY_LIMIT } from "./body-limits";

/**
 * ¿Esta petición sube un archivo? Todas las subidas viajan en el JSON (base64
 * o texto): cualquier `POST …/import` y el `PUT` del logotipo del ticket.
 * Se mira solo el método y la ruta, nunca el cuerpo, que aún no se ha leído.
 */
export function isFileUploadRequest(method: string, path: string): boolean {
  const clean = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (method === "POST") {
    return clean.endsWith("/import");
  }
  if (method === "PUT") {
    return clean === "/tenants/me/ticket-settings/logo";
  }
  return false;
}

/**
 * Un error del parser (cuerpo demasiado grande) llega al filtro de
 * excepciones como un error genérico y sale 500. Se convierte aquí en un 413
 * con mensaje traducido; el resto de errores del parser se deja pasar igual
 * que siempre.
 */
function translateParserError(parser: RequestHandler): RequestHandler {
  const wrapped: RequestHandler = (req, res, next) => {
    parser(req, res, (error?: unknown) => {
      if ((error as { type?: string } | undefined)?.type === "entity.too.large") {
        next(new PayloadTooLargeException({ message: "errors.payload_too_large" }));
        return;
      }
      next(error);
    });
  };
  // Nest omite su parser por defecto solo si ve uno llamado `jsonParser`.
  Object.defineProperty(wrapped, "name", { value: "jsonParser" });
  return wrapped;
}

/**
 * Registra los parsers de JSON de toda la app. Orden:
 *
 *  1. Para las rutas de archivo: se verifica el token de acceso (la misma
 *     verificación criptográfica del `JwtAuthGuard`: RS256, kid, issuer y
 *     audience) ANTES de leer ni un byte del cuerpo; sin token válido, 401.
 *     Con token, un parser de 7 MB lee el cuerpo y lo marca como leído.
 *  2. Para todo lo demás, el parser general de 512 KB. body-parser se salta
 *     si el cuerpo ya está leído, así que las rutas de archivo no pasan dos
 *     veces.
 *
 * Los guards siguen corriendo después, como siempre (permisos, plan, y la
 * revocación por época, que consulta Redis y por eso no se repite aquí).
 *
 * El parser de Nest por defecto no se duplica: Nest omite el suyo cuando ya
 * hay uno llamado `jsonParser` en la pila.
 */
export function applyBodyParsers(app: NestExpressApplication): void {
  const tokens = app.get(TokenService, { strict: false });
  // `express` no es dependencia directa del API (llega por
  // `@nestjs/platform-express`, que es quien monta la app): se resuelve desde
  // ahí para usar exactamente la misma versión.
  const express = createRequire(require.resolve("@nestjs/platform-express"))(
    "express",
  ) as typeof import("express");

  const fileParser = translateParserError(express.json({ limit: FILE_BODY_LIMIT }));

  const gate = (req: Request, res: Response, next: NextFunction): void => {
    if (!isFileUploadRequest(req.method, req.path)) {
      next();
      return;
    }
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    try {
      if (!token) {
        throw new UnauthorizedException({ message: "auth.missing_token" });
      }
      tokens.verifyAccessToken(token);
    } catch (error) {
      next(
        error instanceof UnauthorizedException
          ? error
          : new UnauthorizedException({ message: "auth.invalid_token" }),
      );
      return;
    }
    fileParser(req, res, next);
  };

  app.use(gate);
  app.use(translateParserError(express.json({ limit: JSON_BODY_LIMIT })));
}
