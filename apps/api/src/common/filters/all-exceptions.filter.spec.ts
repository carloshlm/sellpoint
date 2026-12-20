import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import type { I18nService } from "nestjs-i18n";
import { Prisma } from "../../generated/prisma/client";
import { SpreadsheetBusyException } from "../spreadsheet/spreadsheet-slot";
import { AllExceptionsFilter, UUID_FALLBACK_WARNING } from "./all-exceptions.filter";

// F6-WATCH-02: el filter reporta a Sentry los 5xx (errores nuestros); los
// 4xx son del cliente y ensuciarían el proyecto.
jest.mock("@sentry/node", () => ({ captureException: jest.fn() }));
const sentryMock = jest.requireMock("@sentry/node") as { captureException: jest.Mock };

/**
 * verify #271 C2 / decisión de Carlos (`sdd/f1-auth/decisions-carlos`): el
 * filtro traduce `message` cuando tiene forma de clave i18n (`namespace.key`)
 * y expone `code` con la clave cruda. La traducción real end-to-end (con
 * `I18nService` real + `Accept-Language`) vive en
 * `test/e2e/error-i18n.e2e-spec.ts` — acá se testea la lógica del filtro
 * aislada, con un `I18nService` mockeado.
 */
describe("AllExceptionsFilter", () => {
  let filter: AllExceptionsFilter;
  const jsonMock = jest.fn();
  const statusMock = jest.fn(() => ({ json: jsonMock }));
  let translateMock: jest.Mock;
  let i18n: I18nService;

  function buildHost(request: Record<string, unknown> = { method: "GET", url: "/test" }) {
    return {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;
  }

  const host = buildHost();

  beforeEach(() => {
    jest.clearAllMocks();
    translateMock = jest.fn((key: string) => key);
    i18n = { translate: translateMock } as unknown as I18nService;
    filter = new AllExceptionsFilter(i18n);
  });

  /**
   * Los DOS 429 del sistema hablan distinto (Carlos, 2026-08-31).
   *
   * El throttler GLOBAL frena VOLUMEN: navegar rápido, una oficina entera
   * detrás del mismo NAT, un script descontrolado. Su ThrottlerException trae
   * el texto en inglés del framework ("ThrottlerException: Too Many
   * Requests"), que además llegaba crudo a la pantalla — se mapea a
   * `common.too_many_requests` ("Vas muy rápido…").
   *
   * El presupuesto de CREDENCIALES (AuthEmailThrottlerGuard) frena el
   * adivinado de contraseñas y ya lanza su propia clave. A quien recargó la
   * página quince veces, "Demasiados intentos" le sonaba a acusación y no le
   * decía qué hacer; a quien falló la contraseña cinco veces, "vas muy
   * rápido" le mentiría. Cada portero con su voz.
   */
  it("el 429 del throttler global se traduce a 'vas muy rápido': nunca llega el texto del framework", () => {
    translateMock = jest.fn(() => "Vas muy rápido. Espera unos segundos y vuelve a intentarlo");
    i18n = { translate: translateMock } as unknown as I18nService;
    filter = new AllExceptionsFilter(i18n);

    filter.catch(new ThrottlerException(), host);

    expect(statusMock).toHaveBeenCalledWith(429);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 429,
        code: "common.too_many_requests",
        message: "Vas muy rápido. Espera unos segundos y vuelve a intentarlo",
      }),
    );
  });

  it("el 429 del presupuesto de credenciales conserva SU clave: no se disfraza de volumen", () => {
    translateMock = jest.fn(() => "Demasiados intentos. Intenta de nuevo más tarde");
    i18n = { translate: translateMock } as unknown as I18nService;
    filter = new AllExceptionsFilter(i18n);

    // La misma forma que lanza AuthEmailThrottlerGuard.tooManyAttempts().
    filter.catch(
      new HttpException({ message: "auth.too_many_attempts" }, HttpStatus.TOO_MANY_REQUESTS),
      host,
    );

    expect(statusMock).toHaveBeenCalledWith(429);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 429,
        code: "auth.too_many_attempts",
        message: "Demasiados intentos. Intenta de nuevo más tarde",
      }),
    );
  });

  it("F10-SEC2-26: un 503 que sabe cuándo reintentar lo dice en Retry-After", () => {
    const setHeader = jest.fn();
    const hostConEncabezados = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock, setHeader }),
        getRequest: () => ({ method: "GET", url: "/test" }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(new SpreadsheetBusyException(), hostConEncabezados);

    expect(statusMock).toHaveBeenCalledWith(503);
    expect(setHeader).toHaveBeenCalledWith("Retry-After", "5");
  });

  it("una excepción sin plazo de reintento no pone Retry-After", () => {
    const setHeader = jest.fn();
    const hostConEncabezados = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock, setHeader }),
        getRequest: () => ({ method: "GET", url: "/test" }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(new ServiceUnavailableException("x"), hostConEncabezados);

    expect(setHeader).not.toHaveBeenCalled();
  });

  it("formatea HttpException con mensaje string libre (no clave i18n) sin tocarlo", () => {
    filter.catch(new NotFoundException("Producto no encontrado"), host);

    expect(translateMock).not.toHaveBeenCalled();
    expect(statusMock).toHaveBeenCalledWith(404);
    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 404,
      message: "Producto no encontrado",
      error: "Not Found",
    });
  });

  it("preserva el payload objeto de una HttpException custom", () => {
    filter.catch(
      new ServiceUnavailableException({ status: "error", db: "error", redis: "ok" }),
      host,
    );

    expect(statusMock).toHaveBeenCalledWith(503);
    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 503,
      error: "Service Unavailable",
      status: "error",
      db: "error",
      redis: "ok",
    });
  });

  it("responde 500 genérico sin filtrar detalles internos ante errores no HTTP", () => {
    filter.catch(new Error("password=hunter2 en la línea 42"), host);

    expect(statusMock).toHaveBeenCalledWith(500);
    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 500,
      message: "Internal server error",
      error: "Internal Server Error",
    });
  });

  it("AUTH-REQ-14: message con forma de clave i18n se traduce con el locale de la request, y agrega `code`", () => {
    translateMock.mockReturnValue("Falta el token de autenticación");
    const request = { method: "GET", url: "/me", locale: "es" };

    filter.catch(new UnauthorizedException({ message: "auth.missing_token" }), buildHost(request));

    expect(translateMock).toHaveBeenCalledWith("auth.missing_token", { lang: "es" });
    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 401,
      error: "Unauthorized",
      message: "Falta el token de autenticación",
      code: "auth.missing_token",
    });
  });

  it("si nestjs-i18n no encuentra traducción (devuelve la misma clave), deja el body sin `code` ni tocar `message`", () => {
    translateMock.mockImplementation((key: string) => key); // sin entrada -> nestjs-i18n devuelve la clave
    const request = { method: "GET", url: "/me", locale: "es" };

    filter.catch(
      new UnauthorizedException({ message: "auth.some_key_without_translation" }),
      buildHost(request),
    );

    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 401,
      error: "Unauthorized",
      message: "auth.some_key_without_translation",
    });
  });

  it("traduce también los errores POR CAMPO, que son los que el formulario pinta", () => {
    // El caso que Carlos fotografió: el `message` de arriba se traducía, pero
    // `errors[].message` viajaba crudo y el front lo pintaba tal cual bajo el
    // input — `catalogs.field_required` en la cara del usuario.
    translateMock.mockImplementation((key: string) =>
      key === "catalogs.field_required" ? "Este campo es obligatorio." : key,
    );
    const request = { method: "POST", url: "/products", locale: "es" };

    filter.catch(
      new BadRequestException({
        message: "products.invalid_attributes",
        errors: [{ key: "proveedor", message: "catalogs.field_required" }],
      }),
      buildHost(request),
    );

    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 400,
      error: "Bad Request",
      // Sin traducción disponible, esta queda cruda: es el comportamiento ya
      // establecido y no lo cambia esta mejora.
      message: "products.invalid_attributes",
      errors: [
        {
          key: "proveedor",
          message: "Este campo es obligatorio.",
          // La clave cruda sobrevive para que el front discrimine sin parsear
          // texto, igual que el `code` de nivel superior.
          code: "catalogs.field_required",
        },
      ],
    });
  });

  it("un error por campo sin traducción conserva su clave y no inventa `code`", () => {
    translateMock.mockImplementation((key: string) => key);
    const request = { method: "POST", url: "/products", locale: "es" };

    filter.catch(
      new BadRequestException({
        message: "products.invalid_attributes",
        errors: [{ key: "proveedor", message: "catalogs.sin_traduccion" }],
      }),
      buildHost(request),
    );

    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 400,
      error: "Bad Request",
      message: "products.invalid_attributes",
      errors: [{ key: "proveedor", message: "catalogs.sin_traduccion" }],
    });
  });

  it("no toca `errors` cuando no es la lista de errores por campo", () => {
    // El reporte de importación viaja en `errors` con OTRA forma (row/field) y
    // sus mensajes ya se traducen en el front fila por fila.
    translateMock.mockImplementation((key: string) => key);

    filter.catch(
      new BadRequestException({ message: "products.import_has_errors", errors: "no soy un array" }),
      buildHost({ method: "POST", url: "/products/import", locale: "es" }),
    );

    expect(jsonMock).toHaveBeenCalledWith({
      statusCode: 400,
      error: "Bad Request",
      message: "products.import_has_errors",
      errors: "no soy un array",
    });
  });

  /**
   * F4-UI-02 — el CONTRATO del que depende el carrito del POS.
   *
   * El filtro descarta `args` porque es insumo de la traducción, no dato para
   * el cliente. Pero todo lo DEMÁS que traiga la excepción viaja intacto, y eso
   * es lo que deja al ledger mandar el `sku` del renglón culpable para que el
   * carrito lo pinte encima.
   *
   * Este test existe porque hasta ahora ese pasaje era un ACCIDENTE del
   * `{ args, ...rest }`, sin nada que lo fijara: el día que alguien cambie el
   * filtro por una lista blanca de claves, el POS dejaría de señalar la línea
   * y nadie se enteraría hasta verlo en un mostrador.
   */
  /**
   * Carlos (2026-11-02): la caducidad de un mensaje se lee como en la
   * pantalla, en el idioma de quien pregunta, y no en ISO.
   */
  it("escribe la caducidad de los `args` en el formato del idioma de la petición", () => {
    for (const [locale, esperada] of [
      ["es", "01/10/2027"],
      ["en", "10/01/2027"],
    ] as const) {
      translateMock.mockClear();
      filter.catch(
        new UnprocessableEntityException({
          message: "inventory.expiry_in_past",
          args: { expiresAt: "2027-10-01" },
        }),
        buildHost({ method: "POST", url: "/inventory/documents", locale }),
      );
      expect(translateMock).toHaveBeenCalledWith("inventory.expiry_in_past", {
        lang: locale,
        args: { expiresAt: esperada },
      });
    }
  });

  it("descarta `args` pero deja pasar los demás datos de la excepción", () => {
    translateMock.mockImplementation((key: string) => key);

    filter.catch(
      new UnprocessableEntityException({
        message: "inventory.insufficient_stock",
        args: { sku: "AGUA", available: "1", requested: "2" },
        sku: "AGUA",
      }),
      buildHost({ method: "POST", url: "/pos/sales", locale: "es" }),
    );

    const body = jsonMock.mock.calls[0]?.[0] as Record<string, unknown>;
    // El dato sobrevive…
    expect(body.sku).toBe("AGUA");
    // …y `args` no, que es lo que lo distingue de él.
    expect(body).not.toHaveProperty("args");
  });

  /**
   * F10-MANFIX-17 — el respaldo de `@UuidParam` y de los DTO.
   *
   * Las rutas revisan su id y, desde la F10-MANFIX-20, también las consultas.
   * Si una entrada nueva se escapara, Postgres no podría leer el id como uuid
   * (22P02) y sin esto sería un 500 nuestro con aviso a Sentry. Es el mismo
   * error de quien llama que el de la ruta, y se contesta igual.
   */
  describe("un uuid mal formado que llega a Postgres (F10-MANFIX-17)", () => {
    const driverError = (originalMessage: string) =>
      new Prisma.PrismaClientKnownRequestError(`Invalid input value: ${originalMessage}`, {
        code: "P2007",
        clientVersion: "7.9.0",
        meta: {
          modelName: "Warehouse",
          driverAdapterError: {
            name: "DriverAdapterError",
            cause: {
              originalCode: "22P02",
              originalMessage,
              kind: "InvalidInputValue",
              message: originalMessage,
            },
          },
        },
      });

    it("responde 400 con `common.invalid_id`, como un id de ruta, y no va a Sentry", () => {
      translateMock.mockImplementation((key: string) =>
        key === "common.invalid_id" ? "Ese identificador no es válido." : key,
      );

      filter.catch(
        driverError('invalid input syntax for type uuid: "no-es-un-uuid"'),
        buildHost({ method: "GET", url: "/inventory/expiring?warehouseId=x", locale: "es" }),
      );

      expect(statusMock).toHaveBeenCalledWith(400);
      expect(jsonMock).toHaveBeenCalledWith({
        statusCode: 400,
        error: "Bad Request",
        message: "Ese identificador no es válido.",
        code: "common.invalid_id",
      });
      expect(sentryMock.captureException).not.toHaveBeenCalled();
    });

    it("otro valor que Postgres no pudo leer sigue siendo un 500 nuestro, con Sentry", () => {
      const error = driverError('invalid input syntax for type integer: "abc"');

      filter.catch(error, host);

      expect(statusMock).toHaveBeenCalledWith(500);
      expect(sentryMock.captureException).toHaveBeenCalledWith(error);
    });

    /**
     * F10-MANFIX-20 — el aviso es la señal de que una entrada quedó sin
     * validar, y `query-ids.e2e-spec.ts` lo espía en el `Logger` de Nest para
     * afirmar que ningún id de la consulta llega crudo a la base. Si el filtro
     * avisara por otro lado o con otro texto, esa e2e seguiría en verde sin
     * ver nada: esta prueba es la que la mantiene con los ojos abiertos.
     */
    it("avisa por el `Logger` de Nest con el texto que busca la e2e, y dice qué entrada falta validar", () => {
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      try {
        filter.catch(
          driverError('invalid input syntax for type uuid: "x"'),
          buildHost({ method: "GET", url: "/inventory/expiring?warehouseId=x", locale: "es" }),
        );

        expect(warn).toHaveBeenCalledTimes(1);
        const [message] = warn.mock.calls[0] ?? [];
        expect(String(message).startsWith(UUID_FALLBACK_WARNING)).toBe(true);
        expect(String(message)).toContain("GET /inventory/expiring?warehouseId=x");
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe("reporte a Sentry (F6-WATCH-02)", () => {
    it("un error NO-HTTP (500) se reporta a Sentry", () => {
      const explosion = new Error("se rompió algo interno");

      filter.catch(explosion, host);

      expect(sentryMock.captureException).toHaveBeenCalledWith(explosion);
    });

    it("un 4xx del cliente NO se reporta", () => {
      filter.catch(new NotFoundException({ message: "products.not_found" }), host);

      expect(sentryMock.captureException).not.toHaveBeenCalled();
    });
  });

  /**
   * F10-SEC2 lote 6 (S1, r1-5 y r2-2): el aviso de un 500 dice la ruta, no la
   * búsqueda. La query lleva lo que se buscó, y en Recepción o en el
   * Consultorio eso es el dato personal.
   */
  it("el aviso de un 500 en el log dice la ruta sin la query string", () => {
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      filter.catch(
        new Error("se rompió algo interno"),
        buildHost({ method: "GET", url: "/reception/customers?query=%2B525512345678" }),
      );

      expect(error).toHaveBeenCalledTimes(1);
      const [message] = error.mock.calls[0] ?? [];
      expect(String(message)).toContain("GET /reception/customers");
      expect(String(message)).not.toContain("525512345678");
    } finally {
      error.mockRestore();
    }
  });

  /**
   * F10-SEC2 lote 6 (S2, r3-8) — las carreras perdidas que ningún servicio
   * atrapó.
   *
   * Dos personas confirman lo mismo a la vez, dos altas chocan en un índice
   * único, Postgres aborta a una de dos transacciones que se esperaban: la
   * base se deshace sola y no se pierde nada, pero la persona veía «Error»
   * (500) y Sentry recibía un aviso de algo que no es un error nuestro. Es un
   * 409: alguien más cambió esto al mismo tiempo, y reintentar funciona.
   *
   * Las formas son las que midió una sonda contra Postgres con Prisma 7 y el
   * adapter pg: la consulta del modelo llega como P2002 (único), P2034
   * (40001) o P2039 (el resto); la cruda (`$queryRaw`), siempre como P2010. En
   * todas, el código de Postgres viaja en `meta.driverAdapterError.cause`.
   */
  describe("carreras perdidas: 409 en vez de 500 (F10-SEC2 lote 6)", () => {
    const prismaError = (
      code: string,
      cause: Record<string, unknown>,
      extraMeta: Record<string, unknown> = { modelName: "InventoryDocument" },
    ) =>
      new Prisma.PrismaClientKnownRequestError(
        `Database error. Code: ${String(cause.originalCode)}`,
        {
          code,
          clientVersion: "7.9.0",
          meta: { ...extraMeta, driverAdapterError: { name: "DriverAdapterError", cause } },
        },
      );

    const uniqueViolation = prismaError("P2002", {
      originalCode: "23505",
      originalMessage:
        'duplicate key value violates unique constraint "inventory_documents_purchase_id_key"',
      kind: "UniqueConstraintViolation",
      constraint: { fields: ["purchase_id"] },
    });
    const postgresCause = (code: string, message: string) => ({
      originalCode: code,
      originalMessage: message,
      kind: "postgres",
      code,
      severity: "ERROR",
      message,
    });

    const lostRaces: Array<[string, unknown]> = [
      ["un duplicado en un índice único (P2002)", uniqueViolation],
      [
        "un conflicto de serialización en una consulta del modelo (P2034, 40001)",
        prismaError("P2034", {
          originalCode: "40001",
          originalMessage: "could not serialize access due to concurrent update",
          kind: "TransactionWriteConflict",
        }),
      ],
      [
        "un deadlock en una consulta del modelo (P2039, 40P01)",
        prismaError("P2039", postgresCause("40P01", "deadlock detected")),
      ],
      [
        "un candado que no llegó a tiempo en una consulta del modelo (P2039, 55P03)",
        prismaError("P2039", postgresCause("55P03", "canceling statement due to lock timeout")),
      ],
      [
        "un deadlock en una consulta cruda (P2010, 40P01)",
        prismaError("P2010", postgresCause("40P01", "deadlock detected"), {}),
      ],
      [
        "un candado no disponible en una consulta cruda (P2010, 55P03)",
        prismaError(
          "P2010",
          postgresCause("55P03", 'could not obtain lock on row in relation "stock"'),
          {},
        ),
      ],
      [
        "un conflicto de serialización en una consulta cruda (P2010, 40001)",
        prismaError(
          "P2010",
          {
            originalCode: "40001",
            originalMessage: "could not serialize access due to concurrent update",
            kind: "TransactionWriteConflict",
          },
          {},
        ),
      ],
      [
        "un duplicado en una consulta cruda (P2010, 23505)",
        prismaError(
          "P2010",
          {
            originalCode: "23505",
            originalMessage: "duplicate key value violates unique constraint",
            kind: "UniqueConstraintViolation",
          },
          {},
        ),
      ],
      [
        "el error del adapter sin envolver (DriverAdapterError, 40P01)",
        Object.assign(new Error("deadlock detected"), {
          name: "DriverAdapterError",
          cause: postgresCause("40P01", "deadlock detected"),
        }),
      ],
      [
        "el error crudo del driver pg (55P03)",
        Object.assign(new Error("canceling statement due to lock timeout"), {
          code: "55P03",
          severity: "ERROR",
        }),
      ],
    ];

    it.each(lostRaces)("%s responde 409 con el mensaje de reintentar", (_label, exception) => {
      translateMock.mockImplementation((key: string) =>
        key === "errors.concurrent_change"
          ? "Alguien más cambió esto al mismo tiempo. Vuelve a intentarlo."
          : key,
      );

      filter.catch(exception, buildHost({ method: "POST", url: "/test", locale: "es" }));

      expect(statusMock).toHaveBeenCalledWith(409);
      expect(jsonMock).toHaveBeenCalledWith({
        statusCode: 409,
        error: "Conflict",
        message: "Alguien más cambió esto al mismo tiempo. Vuelve a intentarlo.",
        code: "errors.concurrent_change",
      });
    });

    it.each(lostRaces)("%s no va a Sentry: no es un error nuestro", (_label, exception) => {
      filter.catch(exception, host);

      expect(sentryMock.captureException).not.toHaveBeenCalled();
    });

    it("deja un aviso en el log con el código, la ruta sin la query y el índice que chocó", () => {
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      try {
        filter.catch(
          uniqueViolation,
          buildHost({ method: "POST", url: "/purchases/abc/entry-draft?note=Maria" }),
        );

        expect(warn).toHaveBeenCalledTimes(1);
        const [message] = warn.mock.calls[0] ?? [];
        expect(String(message)).toContain("P2002");
        expect(String(message)).toContain("POST /purchases/abc/entry-draft");
        expect(String(message)).toContain("inventory_documents_purchase_id_key");
        expect(String(message)).not.toContain("Maria");
      } finally {
        warn.mockRestore();
      }
    });

    it("otro error de la base que no es una carrera sigue siendo un 500 nuestro, con Sentry", () => {
      const foreignKey = prismaError("P2003", {
        originalCode: "23503",
        originalMessage: "insert or update violates foreign key constraint",
        kind: "ForeignKeyConstraintViolation",
      });
      const timeout = prismaError(
        "P2039",
        postgresCause("57014", "canceling statement due to statement timeout"),
      );

      for (const exception of [foreignKey, timeout]) {
        jest.clearAllMocks();
        filter.catch(exception, host);

        expect(statusMock).toHaveBeenCalledWith(500);
        expect(sentryMock.captureException).toHaveBeenCalledWith(exception);
      }
    });

    it("un error cualquiera con un `code` que coincide pero sin ser de Postgres sigue en 500", () => {
      const notPostgres = Object.assign(new Error("otra cosa"), { code: "40001" });

      filter.catch(notPostgres, host);

      expect(statusMock).toHaveBeenCalledWith(500);
      expect(sentryMock.captureException).toHaveBeenCalledWith(notPostgres);
    });

    it("el 409 que un servicio ya lanza con su propio mensaje no cambia", () => {
      translateMock.mockImplementation((key: string) =>
        key === "pos.cashbox_already_open" ? "Ya hay una caja abierta." : key,
      );

      filter.catch(new ConflictException({ message: "pos.cashbox_already_open" }), host);

      expect(statusMock).toHaveBeenCalledWith(409);
      expect(jsonMock).toHaveBeenCalledWith({
        statusCode: 409,
        error: "Conflict",
        message: "Ya hay una caja abierta.",
        code: "pos.cashbox_already_open",
      });
    });
  });
});
