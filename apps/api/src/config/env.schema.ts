import { z } from "zod";

const booleanFromString = z
  .enum(["true", "false"])
  .default("true")
  .transform((value) => value === "true");

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url(),
  // Conexiones del pool del API (Sentry SELLPOINT-API-7, 2026-11-25). 20 en
  // producción, cuyo Postgres admite 50; el sandbox admite 20 y la baja a 10
  // en su docker-compose.
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
  REDIS_URL: z.url(),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:5173")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),

  // --- JWT (f1-auth AD-4): kid derivado por thumbprint, resolución
  // BASE64 > PATH > throw vive en JwtKeyProvider, no acá. ---
  JWT_PRIVATE_KEY_BASE64: z.string().optional(),
  JWT_PUBLIC_KEY_BASE64: z.string().optional(),
  JWT_PRIVATE_KEY_PATH: z.string().optional(),
  JWT_PUBLIC_KEY_PATH: z.string().optional(),
  JWT_ISSUER: z.string().default("sellpoint-api"),
  JWT_AUDIENCE: z.string().default("sellpoint-app"),
  JWT_ACCESS_TTL_MIN: z.coerce.number().int().positive().default(15),

  // --- Mail (f1-auth AD-9) ---
  MAIL_DRIVER: z.enum(["console", "resend", "noop"]).default("console"),
  MAIL_FROM: z.string().optional(),
  // F6-WATCH-02: DSN de Sentry — vacío/ausente = Sentry apagado (dev y
  // sandbox no reportan; solo el .env de producción lo lleva).
  SENTRY_DSN: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  APP_URL: z.url().default("http://localhost:5173"),

  // --- Cookie de refresh (f1-auth AD-5, contrato vinculante D6 vps-multidominio) ---
  COOKIE_DOMAIN: z.string().default(""),
  // Obligatoria, SIN default (R9 del design): un default que "funciona" en
  // dev es justo el tipo de var que alguien olvida setear en prod.
  REFRESH_COOKIE_PATH: z.string().min(1),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  REFRESH_FAMILY_MAX_DAYS: z.coerce.number().int().positive().default(30),

  // --- Throttling (f1-auth AD-7) ---
  THROTTLE_ENABLED: booleanFromString,
  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(1),
  // 300 y no 100 (Carlos, 2026-08-31): es un límite ANTI-BOT, no de uso.
  // Medido en el navegador: una carga completa de página dispara 4-6
  // peticiones, así que 100/min se agotaba con ~17 recargas — y Carlos lo
  // logró él solo recargando rápido, con el agravante de que la IP se
  // comparte por oficina (NAT). A 300/min caben ~50 cargas por minuto entre
  // todos los que comparten la IP; un bot dañino manda miles.
  THROTTLE_GLOBAL_LIMIT: z.coerce.number().int().positive().default(300),
  THROTTLE_GLOBAL_TTL_SEC: z.coerce.number().int().positive().default(60),
  THROTTLE_AUTH_IP_LIMIT: z.coerce.number().int().positive().default(5),
  THROTTLE_AUTH_IP_TTL_SEC: z.coerce.number().int().positive().default(900),
  THROTTLE_AUTH_EMAIL_LIMIT: z.coerce.number().int().positive().default(10),
  THROTTLE_AUTH_EMAIL_TTL_SEC: z.coerce.number().int().positive().default(3600),

  // --- Billing (F7-ADMIN-01) ---
  // Whitelist del backoffice, separada por comas. Es la SEGUNDA llave del
  // PlatformAdminGuard (en AND con users.is_platform_admin): sin ella,
  // nadie entra a /admin/* — obligatoria en producción (superRefine).
  BILLING_ADMIN_EMAILS: z.string().default(""),
  // A quién se le AVISA (solicitudes de plan, prospectos del sitio), separado
  // de quién puede ENTRAR (la lista de arriba) desde el 2026-09-19. Opcional:
  // vacía, los avisos van a BILLING_ADMIN_EMAILS, como siempre.
  PLATFORM_NOTIFY_EMAILS: z.string().default(""),
  // F7-CRON-01: el barrido diario. Apagado por DEFAULT (a diferencia del
  // throttle): degradar suscripciones es opt-in explícito del ambiente — los
  // tests y cualquier entorno nuevo jamás registran el cron sin decidirlo.
  BILLING_CRON_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  BILLING_CRON_TZ: z.string().default("America/Mexico_City"),
  BILLING_CRON_HOUR: z.coerce.number().int().min(0).max(23).default(3),

  // --- Sitio público (F11-SITE-LEAD-10) ---
  // El barrido que borra los prospectos de más de 24 meses. Mismo criterio que
  // BILLING_CRON_ENABLED y por la misma razón, con más fuerza: esto BORRA
  // filas. Apagado por default — en tests jamás corre solo. La hora y la zona
  // NO son variables: viven como constantes en `site-cron.registrar.ts`,
  // porque nadie va a querer mover a qué hora se purgan prospectos.
  SITE_LEADS_RETENTION_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // F10-SEC2-21: la limpieza diaria de lo que ya venció (sesiones, enlaces de
  // correo y visitas del sitio). Misma regla que la de arriba: BORRA filas,
  // así que va apagada por default y cada ambiente la prende a propósito.
  DATA_RETENTION_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

export const envSchema = baseEnvSchema.superRefine((config, ctx) => {
  if (config.NODE_ENV === "production" && config.BILLING_ADMIN_EMAILS.trim() === "") {
    ctx.addIssue({
      code: "custom",
      path: ["BILLING_ADMIN_EMAILS"],
      message:
        "BILLING_ADMIN_EMAILS es obligatoria en producción (F7-ADMIN-01): sin ella el backoffice no tiene dueño.",
    });
  }

  if (config.COOKIE_DOMAIN !== "") {
    ctx.addIssue({
      code: "custom",
      path: ["COOKIE_DOMAIN"],
      message:
        "COOKIE_DOMAIN debe quedar vacío — cookie host-only, ver D6 de vps-multidominio. NUNCA Domain=.laradoc.com.",
    });
  }

  if (config.MAIL_DRIVER === "resend" && (!config.MAIL_FROM || !config.RESEND_API_KEY)) {
    ctx.addIssue({
      code: "custom",
      path: ["MAIL_DRIVER"],
      message: "MAIL_DRIVER=resend requiere MAIL_FROM y RESEND_API_KEY.",
    });
  }

  if (config.NODE_ENV === "production" && config.MAIL_DRIVER !== "resend") {
    ctx.addIssue({
      code: "custom",
      path: ["MAIL_DRIVER"],
      message: "MAIL_DRIVER=console/noop está prohibido en NODE_ENV=production (R8 del design).",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);

  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Variables de entorno inválidas:\n${detail}`);
  }

  return result.data;
}
