import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { Env } from "../../../config/env.schema";
import { RedisThrottlerStorage } from "../../../infrastructure/throttle/redis-throttler.storage";
import {
  authEmailIpThrottleKey,
  authEmailThrottleKey,
  authIpThrottleKey,
  authMailThrottleKey,
  normalizeThrottleEmail,
} from "../auth-throttle.keys";

// AUTH-REQ-12 / design AD-7: "10/hora por email" solo aplica en las rutas
// donde un email puede usarse para hostigar a un tercero (adivinar password
// ajena, o inundarlo de mails de reset). `register-tenant` también recibe
// email en el body, pero se deja AFUERA a propósito: esa ruta ya tiene su
// propia mitigación (409 + auth-ip, R4 del design) y no dispara ningún mail
// "de otro" ni intenta autenticar.
//
// F10-SEC2-11: entrar y pedir correos ya NO comparten presupuesto. Si lo
// compartieran, quien conoce el correo del dueño gastaría con logins fallidos
// también su forma de pedir una contraseña nueva, y al revés.
const LOGIN_HANDLER = "login";

// `resendVerification` (F10-MANFIX-11) entra por la misma razón que
// forgot-password: le manda un correo al dueño del email, así que sin este
// límite serviría para inundar el buzón de alguien que nunca verificó. Usa la
// MISMA clave (`throttle:auth-mail:{email}`): los dos pedidos comparten el
// presupuesto, no se suman. Se cuenta solo por correo, a propósito: es el
// buzón lo que se cuida, y repartir los pedidos entre IP no debe multiplicar
// los correos. Si alguien lo agota, los enlaces que pidió le llegan al dueño
// y el último le sirve.
const MAIL_HANDLERS = new Set(["forgotPassword", "resendVerification"]);

/**
 * F10-SEC2-11: el tope por correo al entrar, como múltiplo del límite por
 * correo e IP (10 × 10 = 100 por hora con los valores por omisión).
 *
 * Por qué 10×: desde una IP caben a lo más 10 intentos por hora contra un
 * correo (el límite del par), así que para llegar al tope hay que sostener
 * diez IP distintas durante toda la hora; con menos, el dueño entra desde la
 * suya con su contraseña. Y 100 por hora sigue siendo poco para adivinar una
 * contraseña de 12 caracteres o más. Se expresa como múltiplo para que, si se
 * cambia `THROTTLE_AUTH_EMAIL_LIMIT`, el tope lo siga.
 */
const LOGIN_EMAIL_CAP_MULTIPLIER = 10;

/**
 * F1-WEB-AUTH-10: excepciones al throttle de IP de AD-7. Ese límite (5 cada
 * 15 min por IP) existe para frenar el adivinado de credenciales SIN
 * autenticar. `GET /auth/sessions` es una LECTURA que ya exige un JWT válido
 * y que la página de perfil dispara en cada visita: dejarla adentro haría que
 * tres visitas dejaran al usuario —y a toda su oficina detrás del mismo NAT—
 * sin poder ni siquiera loguearse. Un self-DoS, no una protección.
 *
 * `change-password` NO está acá a propósito: verifica la password actual, así
 * que ES superficie de adivinado y consume el mismo presupuesto que login.
 *
 * El acoplamiento por nombre de handler falla SEGURO (renombrar el método
 * pierde la exención y vuelve a throttlear, que es ruidoso pero no un hueco),
 * al revés que `LOGIN_HANDLER` y `MAIL_HANDLERS`.
 *
 * `refresh` se sumó tras un self-DoS REAL en producción (2026-08-14): el
 * bootstrap de sesión del front dispara `POST /auth/refresh` en CADA carga de
 * página, así que **cinco navegaciones en 15 minutos dejaban a la IP sin
 * poder loguearse ni verificar su email** — le pasó a Carlos justo al validar
 * su cuenta. No es superficie de adivinado: autentica con una cookie httpOnly
 * cuyo token es aleatorio de 256 bits, y el reuso ya revoca la familia
 * entera (AD-6). Sigue cubierto por el throttler global (100/60s por IP), que
 * es el que corresponde para volumen, no el presupuesto de credenciales.
 *
 * `acceptTerms` (F11-SITE-LEGAL-03) entra por la misma razón que
 * `listSessions`: exige un JWT válido, no adivina credenciales y lo dispara
 * un diálogo que NO se puede ignorar. Una oficina detrás de un mismo NAT
 * donde seis personas aceptan el mismo día dejaría a la sexta atrapada entre
 * un diálogo obligatorio y un 429 del que no puede salir.
 *
 * `logout` se sumó tras otro bloqueo REAL en producción (2026-12-22): cada
 * cierre de sesión gastaba un intento que nadie devolvía, así que en una caja
 * compartida cinco cambios de turno dejaban fuera al siguiente. Y con los
 * intentos agotados salir respondía 429 SIN revocar la sesión ni borrar la
 * cookie. No adivina nada: se identifica con la misma cookie que `refresh`.
 */
const IP_THROTTLE_EXEMPT_HANDLERS = new Set(["listSessions", "refresh", "acceptTerms", "logout"]);

/**
 * f1-auth AD-7 / U6-02: throttling de `/auth/*` — combina dimensiones
 * independientes en un único guard para poder responder el MISMO 429
 * `auth.too_many_attempts` sin filtrar cuál saltó (AUTH-REQ-12 no exige
 * distinguir, y hacerlo regalaría información a quien está probando
 * credenciales):
 *
 * - IP, siempre (salvo las exenciones de abajo);
 * - al entrar (F10-SEC2-11): correo E IP con el límite por correo, y el
 *   correo solo con un tope diez veces más alto;
 * - al pedir una contraseña nueva o reenviar la verificación: el correo, con
 *   su propio presupuesto.
 *
 * No extiende `ThrottlerGuard` del paquete `@nestjs/throttler`: sus dos
 * throttlers no comparten tracker ni scope de ruta (uno es IP en TODO
 * `/auth/*`, el otro es email SOLO en tres rutas) y el mecanismo de
 * `@SkipThrottle` por controller obligaría a anotar cada controller FUTURO
 * no-auth para excluirlo — un guard local aplicado solo en `AuthController`
 * es más simple y seguro-por-default (design D2: "el guard son ~30 líneas y
 * las leemos todas").
 *
 * Fail-open + WARN si Redis está caído: mismo precedente que
 * `JwtAuthGuard.resolveMaxEpoch` — degradar la ventana de throttle es mejor
 * que tirar 500 en /auth/login por un hipo de Redis.
 */
@Injectable()
export class AuthEmailThrottlerGuard implements CanActivate {
  private readonly logger = new Logger(AuthEmailThrottlerGuard.name);

  constructor(
    private readonly storage: RedisThrottlerStorage,
    private readonly configService: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.configService.get("THROTTLE_ENABLED", { infer: true })) {
      return true;
    }

    const handlerName = context.getHandler().name;

    if (IP_THROTTLE_EXEMPT_HANDLERS.has(handlerName)) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();

    const ipBlocked = await this.checkLimit({
      key: authIpThrottleKey(request.ip),
      limit: this.configService.get("THROTTLE_AUTH_IP_LIMIT", { infer: true }),
      ttlSec: this.configService.get("THROTTLE_AUTH_IP_TTL_SEC", { infer: true }),
      throttlerName: "auth-ip",
    });

    if (ipBlocked) {
      throw this.tooManyAttempts();
    }

    const email = normalizeThrottleEmail((request.body as { email?: unknown } | undefined)?.email);

    // "Si el body no trae email → no aplica (delega al de IP)" (design AD-7).
    if (!email) {
      return true;
    }

    const emailLimit = this.configService.get("THROTTLE_AUTH_EMAIL_LIMIT", { infer: true });
    const emailTtlSec = this.configService.get("THROTTLE_AUTH_EMAIL_TTL_SEC", { infer: true });

    if (handlerName === LOGIN_HANDLER) {
      // Primero el par: si ya se agotó, el intento no gasta el tope del correo
      // (si no, una sola IP bloqueada seguiría acercando al dueño a su tope).
      const pairBlocked = await this.checkLimit({
        key: authEmailIpThrottleKey(request.ip, email),
        limit: emailLimit,
        ttlSec: emailTtlSec,
        throttlerName: "auth-email-ip",
      });
      if (pairBlocked) {
        throw this.tooManyAttempts();
      }

      const emailBlocked = await this.checkLimit({
        key: authEmailThrottleKey(email),
        limit: emailLimit * LOGIN_EMAIL_CAP_MULTIPLIER,
        ttlSec: emailTtlSec,
        throttlerName: "auth-email",
      });
      if (emailBlocked) {
        throw this.tooManyAttempts();
      }
    } else if (MAIL_HANDLERS.has(handlerName)) {
      const mailBlocked = await this.checkLimit({
        key: authMailThrottleKey(email),
        limit: emailLimit,
        ttlSec: emailTtlSec,
        throttlerName: "auth-mail",
      });
      if (mailBlocked) {
        throw this.tooManyAttempts();
      }
    }

    return true;
  }

  private async checkLimit(params: {
    key: string;
    limit: number;
    ttlSec: number;
    throttlerName: string;
  }): Promise<boolean> {
    const ttlMs = params.ttlSec * 1000;

    try {
      const record = await this.storage.increment(
        params.key,
        ttlMs,
        params.limit,
        ttlMs,
        params.throttlerName,
      );
      return record.isBlocked;
    } catch (error) {
      this.logger.warn(
        `Redis inalcanzable al chequear throttle ${params.throttlerName}, fail-open: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  private tooManyAttempts(): HttpException {
    return new HttpException({ message: "auth.too_many_attempts" }, HttpStatus.TOO_MANY_REQUESTS);
  }
}
