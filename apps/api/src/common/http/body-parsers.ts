import { createRequire } from "node:module";
import {
  BadRequestException,
  PayloadTooLargeException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Redis } from "ioredis";
import { REDIS_CLIENT } from "../../infrastructure/redis/redis.tokens";
import { JwtAuthGuard } from "../../modules/auth/guards/jwt-auth.guard";
import { TokenService } from "../../modules/auth/services/token.service";
import { FILE_BODY_LIMIT, JSON_BODY_LIMIT, URLENCODED_BODY_LIMIT } from "./body-limits";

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
 * Un error del parser llega al filtro de excepciones como un error genérico y
 * sale 500. Aquí se convierten en su código, con mensaje traducido:
 *
 *  · cuerpo demasiado grande (o un formulario con demasiados campos): 413;
 *  · una compresión (`Content-Encoding`) que no se sabe leer, o una
 *    codificación de texto (`charset`) no soportada: 415 (F10-SEC2-28).
 *
 * El resto de errores del parser se deja pasar igual que siempre: un JSON
 * malformado (SyntaxError) lo convierte Nest en 400.
 *
 * `name` es el nombre con el que Nest busca su propio parser en la pila: si ya
 * hay uno llamado así (`jsonParser`, `urlencodedParser`), no registra el suyo.
 */
/**
 * Un 400 del parser que no es un JSON malformado ni una petición cortada: el
 * cuerpo no se pudo leer (una compresión rota, un formulario anidado de más,
 * un tamaño declarado que no cuadra). Sin traducirlo, el filtro de excepciones
 * lo ve como un error nuestro y responde 500.
 *
 * El JSON malformado (`entity.parse.failed`) se deja igual: Nest ya lo
 * convierte en 400 con su propio mensaje. Una petición cortada
 * (`request.aborted`) tampoco se toca: ya no hay a quién responderle.
 */
function isUnreadableBodyError(error: unknown): boolean {
  const { status, type } = (error ?? {}) as { status?: unknown; type?: unknown };
  return status === 400 && type !== "entity.parse.failed" && type !== "request.aborted";
}

export function translateParserError(parser: RequestHandler, name: string): RequestHandler {
  const wrapped: RequestHandler = (req, res, next) => {
    parser(req, res, (error?: unknown) => {
      const type = (error as { type?: string } | undefined)?.type;
      if (type === "entity.too.large" || type === "parameters.too.many") {
        next(new PayloadTooLargeException({ message: "errors.payload_too_large" }));
        return;
      }
      if (type === "encoding.unsupported") {
        next(new UnsupportedMediaTypeException({ message: "errors.unsupported_content_encoding" }));
        return;
      }
      if (type === "charset.unsupported") {
        next(new UnsupportedMediaTypeException({ message: "errors.unsupported_charset" }));
        return;
      }
      if (isUnreadableBodyError(error)) {
        next(new BadRequestException({ message: "errors.invalid_request_body" }));
        return;
      }
      next(error);
    });
  };
  Object.defineProperty(wrapped, "name", { value: name });
  return wrapped;
}

/**
 * La «ruta» que el guard ve en la puerta. No lleva `@Public()`, así que el
 * guard la trata como privada y exige una sesión vigente.
 */
class FileUploadGate {
  check(): void {}
}

/**
 * Registra los parsers de toda la app. Orden:
 *
 *  1. Para las rutas de archivo: se revisa la sesión ANTES de leer ni un byte
 *     del cuerpo, con el MISMO `JwtAuthGuard` de la app: la firma (RS256, kid,
 *     issuer y audience) y la época de revocación en Redis (F10-SEC2-28: una
 *     sesión cerrada por un cambio de contraseña, una suspensión o un cambio
 *     de permisos ya no sube 7 MB). Con Redis caído se comporta igual que el
 *     guard: deja pasar con la vigencia del token y lo avisa en el registro.
 *     Sin sesión vigente, 401. Con ella, un parser de 7 MB lee el cuerpo y lo
 *     marca como leído.
 *  2. Para todo lo demás, el parser general de JSON de 512 KB. body-parser se
 *     salta si el cuerpo ya está leído, así que las rutas de archivo no pasan
 *     dos veces.
 *  3. El de formularios urlencoded, con el tope de 100 KB de siempre (el que
 *     ponía Nest), pero con sus errores traducidos: antes, uno más grande
 *     respondía 500.
 *
 * Los guards siguen corriendo después, como siempre (permisos, plan y la
 * misma revisión de sesión). La puerta no escribe `req.user`: le pasa al guard
 * una petición aparte con los mismos encabezados, para que `JwtAuthGuard` de
 * la ruta siga siendo el único que lo escribe (ver
 * `warehouse-scope.interceptor.ts`).
 *
 * Los parsers de Nest por defecto no se duplican: Nest omite los suyos cuando
 * ya hay uno llamado `jsonParser` o `urlencodedParser` en la pila.
 */
export function applyBodyParsers(app: NestExpressApplication): void {
  const guard = new JwtAuthGuard(
    app.get(Reflector),
    app.get(TokenService, { strict: false }),
    app.get<Redis>(REDIS_CLIENT, { strict: false }),
  );
  // `express` no es dependencia directa del API (llega por
  // `@nestjs/platform-express`, que es quien monta la app): se resuelve desde
  // ahí para usar exactamente la misma versión.
  const express = createRequire(require.resolve("@nestjs/platform-express"))(
    "express",
  ) as typeof import("express");

  const fileParser = translateParserError(express.json({ limit: FILE_BODY_LIMIT }), "fileParser");

  const gate = (req: Request, res: Response, next: NextFunction): void => {
    if (!isFileUploadRequest(req.method, req.path)) {
      next();
      return;
    }
    const probe = { headers: req.headers } as Request;
    const context = new ExecutionContextHost(
      [probe, res, next],
      FileUploadGate,
      FileUploadGate.prototype.check,
    );
    guard.canActivate(context).then(
      () => fileParser(req, res, next),
      (error: unknown) =>
        next(
          error instanceof UnauthorizedException
            ? error
            : new UnauthorizedException({ message: "auth.invalid_token" }),
        ),
    );
  };

  app.use(gate);
  app.use(translateParserError(express.json({ limit: JSON_BODY_LIMIT }), "jsonParser"));
  app.use(
    translateParserError(
      express.urlencoded({ extended: true, limit: URLENCODED_BODY_LIMIT }),
      "urlencodedParser",
    ),
  );
}
