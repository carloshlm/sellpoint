import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import * as Sentry from "@sentry/node";
import { Request, Response } from "express";
import { I18nService } from "nestjs-i18n";
import { Prisma } from "../../generated/prisma/client";
import { formatCalendarDateArgs } from "../../i18n/calendar-date-args";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { urlWithoutQuery } from "../logging/url-without-query";
import { isInvalidUuidInput } from "../prisma/invalid-uuid";
import { restriccionViolada } from "../prisma/unique-violation";

const STATUS_TEXT: Record<number, string> = Object.fromEntries(
  Object.entries(HttpStatus)
    .filter(([, value]) => typeof value === "number")
    .map(([name, value]) => [
      value,
      name
        .toLowerCase()
        .split("_")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" "),
    ]),
);

// Convención del proyecto (ver zod-validation.pipe.ts, jwt-auth.guard.ts,
// auth.service.ts, etc.): TODO `message` que es una clave i18n cruda tiene
// forma `namespace.key` (minúsculas + guion bajo). Mensajes libres de Nest
// (ej. `new NotFoundException("Producto no encontrado")`) NUNCA matchean
// este patrón, así que pasan sin traducir.
const I18N_KEY_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/**
 * El comienzo del aviso que deja el respaldo de los uuid (ver `catch`).
 * Exportado para `query-ids.e2e-spec.ts`, que lo espía para afirmar que
 * ningún id llega crudo a la base: con el texto repetido allá, cambiarlo acá
 * dejaría esa prueba ciega sin que fallara.
 */
export const UUID_FALLBACK_WARNING = "Un uuid mal formado llegó a Postgres";

/**
 * F10-SEC2 lote 6 (S2, r3-8) — los códigos de una carrera perdida.
 *
 * Prisma los dice con su código en la consulta del modelo: P2002 (un
 * duplicado en un índice único) y P2034 (el 40001 de Postgres). El resto
 * llega como P2039 (consulta del modelo) o P2010 (consulta cruda), y lo que
 * distingue a una carrera es el código de Postgres que viaja en
 * `meta.driverAdapterError.cause.originalCode`: 23505 (único), 40P01
 * (deadlock), 40001 (serialización) y 55P03 (candado no disponible, que con
 * el `lock_timeout` de `PrismaService` es «esperé 5 s y no llegó»). Medido con
 * una sonda contra Postgres con Prisma 7 y el adapter pg.
 */
const LOST_RACE_PRISMA_CODES = new Set(["P2002", "P2034"]);
const LOST_RACE_POSTGRES_CODES = new Set(["23505", "40P01", "40001", "55P03"]);

/** El comienzo del aviso que deja una carrera perdida en el log. */
const LOST_RACE_WARNING = "Carrera perdida que nadie atrapó";

/**
 * El código de la carrera perdida, o `null` si el error no es una.
 *
 * Mira las tres formas en que el error puede llegar: envuelto por Prisma (la
 * de todos los días), el `DriverAdapterError` del adapter sin envolver, y el
 * error crudo del driver `pg`, que trae `code` y `severity`. El `severity` es
 * lo que asegura que el `code` es de Postgres y no de otra cosa.
 */
function lostRaceCode(exception: unknown): string | null {
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (LOST_RACE_PRISMA_CODES.has(exception.code)) {
      return exception.code;
    }
    return postgresCodeOfDriverError(
      (exception.meta as { driverAdapterError?: unknown } | undefined)?.driverAdapterError,
    );
  }

  if (!(exception instanceof Error)) {
    return null;
  }
  if (exception.name === "DriverAdapterError") {
    return postgresCodeOfDriverError(exception);
  }
  const { code, severity } = exception as Error & { code?: unknown; severity?: unknown };
  return typeof code === "string" &&
    typeof severity === "string" &&
    LOST_RACE_POSTGRES_CODES.has(code)
    ? code
    : null;
}

function postgresCodeOfDriverError(driverError: unknown): string | null {
  const originalCode = (driverError as { cause?: { originalCode?: unknown } } | undefined)?.cause
    ?.originalCode;
  return typeof originalCode === "string" && LOST_RACE_POSTGRES_CODES.has(originalCode)
    ? originalCode
    : null;
}

/**
 * AUTH-REQ-14 / decisión de Carlos (`sdd/f1-auth/decisions-carlos`,
 * resolviendo verify #271 C2): el BACKEND traduce los errores. Acá, y no en
 * el front, porque la infra i18n (LocaleResolverMiddleware + JSONs es/en de
 * F1-LOCALE) ya sirve a cualquier cliente de la API, no solo a la SPA.
 *
 * Se resuelve el locale con `getLocale(request)` (mismo helper que consume
 * `RequestLocaleResolver` de nestjs-i18n) en vez de `I18nContext.current()`
 * porque un `ExceptionFilter` corre fuera del ciclo de vida normal de
 * interceptors/pipes donde nestjs-i18n bindea el contexto — el locale YA
 * está resuelto por request (`LocaleResolverMiddleware`, montado con `'*'`
 * en `AppModule.configure()`, corre ANTES que cualquier guard).
 *
 * Contrato de respuesta: `message` queda TRADUCIDO; `code` conserva la
 * clave cruda para que el front discrimine sin parsear texto.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly i18n: I18nService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & RequestWithLocale>();

    // F10-MANFIX-17: el respaldo de `@UuidParam` y de los DTO. Un id que llegó
    // crudo a la base por una entrada sin validar es el mismo error de quien
    // llama que un id de ruta malo, y se contesta igual: 400
    // `common.invalid_id`, no un 500 nuestro con aviso a Sentry. Desde la
    // F10-MANFIX-20 ninguna entrada conocida llega hasta acá (los ids de la
    // consulta se validan en su DTO): es una red, y el aviso en el log es para
    // encontrar la entrada que se escapó y validarla donde nace.
    if (isInvalidUuidInput(exception)) {
      this.logger.warn(
        `${UUID_FALLBACK_WARNING} en ${request.method} ${request.url}: falta validarlo en la entrada`,
      );
      this.catch(new BadRequestException({ message: "common.invalid_id" }), host);
      return;
    }

    // F10-SEC2 lote 6 (S2, r3-8): una carrera perdida que ningún servicio
    // atrapó. La transacción ya se deshizo y no se perdió nada; quien llama
    // necesita saber que alguien más cambió esto al mismo tiempo y que
    // reintentar funciona. Es un 409 y no va a Sentry: no es un error nuestro.
    // Lo que cada servicio ya atrapa (por ejemplo, el P2002 con su mensaje
    // propio) llega acá como `HttpException` y no pasa por aquí. El aviso en
    // el log lleva el índice que chocó: si un P2002 se repite siempre en el
    // mismo, no es una carrera sino una validación que falta.
    const lostRace = lostRaceCode(exception);
    if (lostRace) {
      const constraint = restriccionViolada(exception);
      this.logger.warn(
        `${LOST_RACE_WARNING} (${lostRace}${constraint ? `, ${constraint}` : ""}) en ${request.method} ${urlWithoutQuery(request.url)}: se respondió 409`,
      );
      this.catch(new ConflictException({ message: "errors.concurrent_change" }), host);
      return;
    }

    const statusCode =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    // F6-WATCH-02: los 5xx son errores NUESTROS y van a Sentry (si hay DSN
    // configurado; sin init, captureException es un no-op silencioso). Los
    // 4xx son del cliente — reportarlos ensuciaría el proyecto con ruido.
    if (statusCode >= 500) {
      Sentry.captureException(exception);
    }
    const error = STATUS_TEXT[statusCode] ?? "Error";

    let body: Record<string, unknown>;

    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      body =
        typeof payload === "string"
          ? { statusCode, message: payload, error }
          : { statusCode, error, ...payload };
    } else {
      // F10-SEC2 lote 6 (S1): la ruta sin la query, que lleva lo que se buscó.
      this.logger.error(
        `Unhandled exception en ${request.method} ${urlWithoutQuery(request.url)}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      body = {
        statusCode,
        message: "Internal server error",
        error,
      };
    }

    // Los DOS 429 del sistema hablan distinto (Carlos, 2026-08-31; antes
    // 2026-08-26 se mapeaba todo a `auth.too_many_attempts`).
    //
    // La ThrottlerException del portero GLOBAL frena VOLUMEN —navegar rápido,
    // una oficina detrás del mismo NAT— y trae el texto en inglés del
    // framework, no una clave i18n: se mapea a "vas muy rápido", que dice qué
    // pasó y qué hacer. El presupuesto de CREDENCIALES ya lanza su propia
    // clave (`auth.too_many_attempts`) y NO se toca: a quien recargó quince
    // veces, "demasiados intentos" le sonaba a acusación; a quien falló la
    // contraseña cinco veces, "vas muy rápido" le mentiría. Se distingue por
    // el TIPO de la excepción, no adivinando por el texto.
    if (statusCode === HttpStatus.TOO_MANY_REQUESTS && exception instanceof ThrottlerException) {
      body.message = "common.too_many_requests";
    }

    body = this.translateIfKey(body, request);

    // F10-SEC2-26: un 503 que sabe cuándo conviene reintentar (por ejemplo, la
    // fila de hojas de cálculo llena) lo dice en `Retry-After`.
    const retryAfter = (exception as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
    if (typeof retryAfter === "number") {
      response.setHeader("Retry-After", String(retryAfter));
    }

    response.status(statusCode).json(body);
  }

  private translateIfKey(
    body: Record<string, unknown>,
    request: Request & RequestWithLocale,
  ): Record<string, unknown> {
    const locale = getLocale(request);
    // `args` viaja en el cuerpo de la excepción junto al `message`, y hay que
    // pasarlo: sin él, un mensaje con interpolación llega al usuario con el
    // placeholder crudo («La presentación «{presentationName}» solo acepta…»).
    // El bug estuvo latente desde F2 porque hasta ahora ningún mensaje general
    // interpolaba — los que sí lo hacían eran los errores POR CAMPO, que ya
    // pasaban sus `args` unas líneas más abajo.
    const translated = this.translateKey(
      body.message,
      locale,
      body.args as Record<string, unknown> | undefined,
    );

    // Los errores POR CAMPO viajan aparte del `message` de arriba y son los que
    // el formulario pinta bajo cada input. Sin esto se mostraban crudos —era el
    // `catalogs.field_required` que se veía en pantalla— aunque el mensaje
    // general saliera perfecto.
    const errors = this.translateFieldErrors(body.errors, locale);

    // `args` no sale en la respuesta: es insumo de la traducción, no dato para
    // el cliente (mismo criterio que los errores por campo).
    const { args: _discarded, ...rest } = body;
    return {
      ...rest,
      ...(translated ? { message: translated.text, code: translated.key } : {}),
      ...(errors ? { errors } : {}),
    };
  }

  /**
   * Traduce si el valor es una clave i18n Y existe la entrada. Devuelve `null`
   * cuando no hay nada que cambiar, para que el llamador deje el body intacto:
   * la clave cruda es mejor que romper la respuesta.
   */
  private translateKey(
    value: unknown,
    locale: string,
    args?: Record<string, unknown>,
  ): { text: string; key: string } | null {
    if (typeof value !== "string" || !I18N_KEY_PATTERN.test(value)) {
      return null;
    }

    // nestjs-i18n devuelve la clave misma cuando no hay entrada. La caducidad
    // de los `args` llega en ISO y se escribe en el formato del idioma.
    const translated = this.i18n.translate(value, {
      lang: locale,
      args: formatCalendarDateArgs(args, locale),
    });
    if (typeof translated !== "string" || translated === value) {
      return null;
    }

    return { text: translated, key: value };
  }

  /**
   * `errors: [{ key, message }]` — el contrato de los errores por campo que
   * emiten el validador de atributos y el pipe de Zod. Cualquier otra forma
   * (por ejemplo el reporte de la importación, que trae `row`/`field`) se
   * devuelve intacta.
   */
  private translateFieldErrors(value: unknown, locale: string): unknown[] | null {
    if (!Array.isArray(value)) {
      return null;
    }

    let changed = false;
    const translated = value.map((item) => {
      if (item === null || typeof item !== "object") {
        return item;
      }
      const entry = item as Record<string, unknown>;
      const args = entry.args as Record<string, unknown> | undefined;
      const result = this.translateKey(entry.message, locale, args);
      if (!result) {
        return item;
      }
      changed = true;
      // `args` era el insumo de la traducción: ya cumplió su función y no le
      // dice nada al cliente. Se va del body para no filtrar ruido interno.
      const { args: _discarded, ...rest } = entry;
      return { ...rest, message: result.text, code: result.key };
    });

    return changed ? translated : null;
  }
}
