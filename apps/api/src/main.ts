import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import * as Sentry from "@sentry/node";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module";
import { exposeApiDocs } from "./common/http/api-docs";
import { applyBodyParsers } from "./common/http/body-parsers";
import { resolveCorsOptions } from "./common/http/cors";
import { installGracefulShutdown } from "./common/http/graceful-shutdown";
import { buildSentryOptions } from "./common/logging/sentry-options";
import { Env } from "./config/env.schema";

async function bootstrap() {
  // F6-WATCH-02: Sentry SOLO con DSN presente (producción). Solo errores:
  // tracing/profiling apagados — la LEY de la Fase 6 no paga observabilidad
  // de lujo con 2-3 clientes.
  // F10-SEC2 lote 6: sin el cuerpo, la query ni las cookies de la petición
  // (ver `common/logging/sentry-options.ts`).
  if (process.env.SENTRY_DSN) {
    Sentry.init(
      buildSentryOptions({ dsn: process.env.SENTRY_DSN, appVersion: process.env.APP_VERSION }),
    );
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));

  const configService = app.get(ConfigService<Env, true>);

  // f1-auth AD-7/U6-02: system.laradoc.com va GRIS en Cloudflare — el
  // X-Forwarded-For que arma nginx-edge trae la IP REAL del cliente. Con
  // `hops=1` Express confía SOLO en el ÚLTIMO proxy (nginx-edge) para
  // resolver `req.ip`; NUNCA `true` — eso confiaría en cualquier
  // X-Forwarded-For que mande el propio cliente, permitiendo evadir el
  // throttle falseando la IP.
  app.set("trust proxy", configService.get("TRUST_PROXY_HOPS", { infer: true }));
  app.use(helmet());
  // f1-auth U4: la cookie de refresh (httpOnly, AD-5) llega en el header
  // Cookie de cada request — sin este middleware, POST /auth/refresh y
  // /auth/logout no tienen forma de leerla vía req.cookies.
  app.use(cookieParser());
  // F10-SEC2-01: topes de cuerpo por ruta (512 KB general; 7 MB solo en las
  // rutas de archivo y con sesión válida verificada antes de leer). El porqué
  // y los valores, en `common/http/body-limits.ts` y `body-parsers.ts`.
  applyBodyParsers(app);
  // F11-SITE-LEAD-06: CORS por RUTA (delegate de `cors`, sin hacks). La
  // aplicación conserva su trato de siempre; los dos endpoints del sitio
  // público van sin credenciales y solo con POST/OPTIONS. El porqué, en
  // `common/http/cors.ts`.
  const corsOrigins = configService.get("CORS_ORIGINS", { infer: true });
  app.enableCors((request, callback) => {
    callback(null, resolveCorsOptions(request.url, corsOrigins));
  });

  // F10-SEC-02: la documentación del API no se monta en producción; ver
  // `common/http/api-docs.ts`.
  if (exposeApiDocs(configService.get("NODE_ENV", { infer: true }))) {
    const openApiConfig = new DocumentBuilder()
      .setTitle("SellPointy API")
      .setDescription("API de control de inventario y punto de venta")
      .setVersion("0.0.1")
      .build();
    const document = SwaggerModule.createDocument(app, openApiConfig);
    SwaggerModule.setup("docs", app, document, {
      jsonDocumentUrl: "openapi.json",
    });
  }

  await app.listen(process.env.PORT ?? 3000);

  // F10-SEC2-20: un despliegue no corta una venta a la mitad. NO es
  // `enableShutdownHooks()`: ese desconecta la base ANTES de cerrar el
  // servidor HTTP. El orden y el porqué, en `common/http/graceful-shutdown.ts`.
  const logger = app.get(Logger);
  installGracefulShutdown(app, { log: (message) => logger.log(message, "Shutdown") });
}
bootstrap();
