import { Injectable, NotFoundException } from "@nestjs/common";
import { endOfDayUtc, startOfDayUtc } from "@sellpoint/shared";
import { Prisma } from "../../../generated/prisma/client";
import { IpCountryService } from "../../../infrastructure/geo/ip-country.service";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service";
import { CHALLENGE_TTL_MS } from "../passkeys/auth-challenge.service";
import type { VerifiedSecondStep } from "../passkeys/second-step.service";
import { plainIp } from "../sessions/session-list";
import { describeBrowser } from "../trusted-devices/describe-browser";
import type { AuthUser } from "../types/auth-user";
import type { SignInsQueryDto } from "./sign-ins.dto";

/** Cada registro de la auditoría y cómo terminó ese intento. */
const RESULTS = {
  "auth.login.success": "entered",
  "auth.login.failed": "wrong_password",
  "auth.login.second_step_failed": "passkey_failed",
  "auth.login.second_step_required": "passkey_pending",
  "auth.login.passkey_setup_required": "passkey_setup_pending",
  "auth.login.device_not_authorized": "device_not_authorized",
  "auth.login.device_not_for_user": "device_not_for_user",
  "auth.login.suspended": "suspended",
} as const;

type SignInAction = keyof typeof RESULTS;
export type SignInResult = (typeof RESULTS)[SignInAction];

const ACTIONS = Object.keys(RESULTS) as SignInAction[];
/** Los que dejan el intento a medias: acertó la contraseña y falta la passkey. */
const PENDING: SignInAction[] = [
  "auth.login.second_step_required",
  "auth.login.passkey_setup_required",
];
/** Los que cierran un intento a medias: completó el segundo paso o lo falló. */
const SETTLED: SignInAction[] = ["auth.login.success", "auth.login.second_step_failed"];
/** El reto se canjea antes de vencer, pero su registro se escribe un poco después. */
const SETTLED_WITHIN_MS = CHALLENGE_TTL_MS + 60_000;

export interface SignInRow {
  id: string;
  at: Date;
  /** `null` solo si la persona ya no existe: a un usuario se le suspende, no se borra. */
  user: { id: string; name: string; email: string; isSupport: boolean } | null;
  result: SignInResult;
  /** Con qué confirmó su identidad después de la contraseña, si se le pidió. */
  secondStep: VerifiedSecondStep["kind"] | null;
  browser: string | null;
  os: string | null;
  /** El equipo autorizado desde el que entró. Se guarda desde el 2026-12-24. */
  deviceName: string | null;
  ip: string | null;
  /** «MX». `null` en una red local o si no se sabe. */
  country: string | null;
}

export interface SignInPage {
  rows: SignInRow[];
  total: number;
  page: number;
  pageSize: number;
}

interface AuditRow {
  id: string;
  at: Date;
  action: SignInAction;
  after: { secondStep?: VerifiedSecondStep["kind"]; device?: string } | null;
  ip: string | null;
  user_agent: string | null;
  user_id: string | null;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  is_support: boolean | null;
}

/**
 * F10-SIGNINS — quién entró al negocio, quién lo intentó y desde dónde. Lee la
 * auditoría, que nadie puede editar ni borrar, así que trae también lo anterior a
 * esta pantalla.
 *
 * Con passkey, un intento deja DOS registros: acertar la contraseña y completar
 * el segundo paso. Si se completó, el primero sobra y no sale; si no, es lo más
 * importante de la lista, porque alguien que no tiene la passkey sabe la
 * contraseña. Son el mismo intento si llevan el mismo reto, y nada más: si
 * bastara con venir del mismo equipo, un ladrón borraría su huella fallando la
 * contraseña, o se la borraría la persona al entrar enseguida.
 *
 * Los registros anteriores al 2026-12-24 no dicen su reto. Esos sí se emparejan
 * por navegador, dirección y hora, y solo con un segundo paso.
 *
 * Un correo que no es de nadie no sale: no se sabe de qué negocio sería.
 *
 * Los del usuario de soporte de SellPointy tampoco salen, y la pantalla lo dice
 * al pie (F10-SIGNINS-02). Solo el backoffice los pide, con `withSupport`: quien
 * lo olvide, los oculta.
 */
@Injectable()
export class SignInsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ipCountry: IpCountryService,
  ) {}

  async list(
    { tenantId }: Pick<AuthUser, "tenantId">,
    query: SignInsQueryDto,
    { withSupport = false }: { withSupport?: boolean } = {},
  ): Promise<SignInPage> {
    const { page, pageSize } = query;
    const { total, rows } = await this.prisma.withTenantContext(tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { timezone: true },
      });
      if (!tenant) {
        throw new NotFoundException({ message: "billing.tenant_not_found" });
      }
      const matching = matchingSignIns(tenantId, tenant.timezone, query, withSupport);
      const [count] = await tx.$queryRaw<{ total: number }[]>`
        SELECT COUNT(*)::int AS total ${matching}`;
      const found = await tx.$queryRaw<AuditRow[]>`
        SELECT a.id, a.created_at AS at, a.action, a.after, a.ip, a.user_agent, a.user_id,
               u.email, u.first_name, u.last_name, u.is_support
        ${matching}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
      return { total: count?.total ?? 0, rows: found };
    });
    return { rows: rows.map((row) => this.toRow(row)), total, page, pageSize };
  }

  private toRow(row: AuditRow): SignInRow {
    const ip = plainIp(row.ip);
    return {
      id: row.id,
      at: row.at,
      user:
        row.user_id === null || row.email === null
          ? null
          : {
              id: row.user_id,
              name: `${row.first_name} ${row.last_name}`,
              email: row.email,
              isSupport: row.is_support === true,
            },
      result: RESULTS[row.action],
      secondStep: row.after?.secondStep ?? null,
      ...describeBrowser(row.user_agent),
      deviceName: row.after?.device ?? null,
      ip,
      country: this.ipCountry.lookup(ip),
    };
  }
}

/** El `FROM … WHERE`, el mismo para contar y para traer la página. */
function matchingSignIns(
  tenantId: string,
  timezone: string,
  { from, to, userId, result }: SignInsQueryDto,
  withSupport: boolean,
): Prisma.Sql {
  const actions = ACTIONS.filter(
    (action) => result === undefined || (RESULTS[action] === "entered") === (result === "entered"),
  );
  return Prisma.sql`
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.user_id
    WHERE a.tenant_id = ${tenantId}::uuid
      -- Repite el filtro del índice audit_logs_sign_ins_idx, para que lo use.
      AND a.action LIKE 'auth.login.%'
      AND a.action = ANY(${actions})
      ${from ? Prisma.sql`AND a.created_at >= ${startOfDayUtc(from, timezone)}` : Prisma.empty}
      ${to ? Prisma.sql`AND a.created_at < ${endOfDayUtc(to, timezone)}` : Prisma.empty}
      ${userId ? Prisma.sql`AND a.user_id = ${userId}::uuid` : Prisma.empty}
      ${withSupport ? Prisma.empty : Prisma.sql`AND u.is_support IS NOT TRUE`}
      AND NOT (
        a.action = ANY(${PENDING})
        AND EXISTS (
          SELECT 1 FROM audit_logs b
          WHERE b.tenant_id = a.tenant_id
            AND b.action LIKE 'auth.login.%'
            AND b.action = ANY(${SETTLED})
            AND b.user_id = a.user_id
            AND b.created_at > a.created_at
            AND b.created_at <= a.created_at + ${SETTLED_WITHIN_MS} * INTERVAL '1 millisecond'
            AND CASE
              WHEN a.after->>'challengeId' IS NOT NULL
                THEN b.after->>'challengeId' = a.after->>'challengeId'
              ELSE b.ip IS NOT DISTINCT FROM a.ip
                AND b.user_agent IS NOT DISTINCT FROM a.user_agent
                AND (b.action <> 'auth.login.success' OR b.after->>'secondStep' IS NOT NULL)
            END
        )
      )`;
}
