import { Inject, Injectable, Logger } from "@nestjs/common";
import { GRACE_DAYS, graceEndsAt, localCalendarDate } from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { MAILER, type MailerPort, type MailTemplate } from "../mail/mailer.port";
import { EntitlementsService } from "./entitlements.service";

const DIA_MS = 86_400_000;

/**
 * Cuenta interna (2026-12-20): el barrido no la mueve ni le avisa. Va en las
 * TRES consultas (las transiciones, los recordatorios y el reintento de avisos
 * pendientes): un aviso que quedó pendiente antes de la marca tampoco sale.
 */
const NO_INTERNA = { isInternal: false } as const;

type SubAfectada = {
  id: string;
  tenantId: string;
  status: string;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  dueAt: Date | null;
  graceEndsAt: Date | null;
  plan: { name: string };
};

type Negocio = { id: string; name: string; timezone: string };

/**
 * F7-CRON — el barrido diario del ciclo de cobro.
 *
 * ── La regla de oro ─────────────────────────────────────────────────────
 * Este job SOLO DEGRADA: trial vencido → free; due vencido → past_due (o
 * canceled si el cliente ya se despidió con cancel_at_period_end); gracia
 * vencida → free. PROMOVER es siempre un acto humano (registrar el pago en
 * el backoffice) — un bug aquí no puede regalar un plan.
 *
 * ── Idempotencia por construcción ───────────────────────────────────────
 * Las transiciones son `updateMany … WHERE status='X'`: si otra pasada (o
 * una segunda instancia) ya movió la fila, el count es 0 y no se audita ni
 * se avisa dos veces. Los avisos rebotan en el UNIQUE de
 * `billing_notifications` (P2002 = ya enviado). Correr el job dos veces es
 * inofensivo — y `POST /admin/billing/jobs/run-daily` existe justo para eso.
 *
 * ── Contextos ───────────────────────────────────────────────────────────
 * Las LECTURAS cross-tenant pasan por `withBillingAdminContext` (la única
 * puerta); cada MUTACIÓN + su audit corren dentro del `withTenantContext`
 * del tenant afectado (audit_logs tiene RLS). El mail sale DESPUÉS del
 * commit, best-effort — un SMTP caído jamás revierte una transición.
 *
 * ── Un aviso que no salió se reintenta (F10-SEC2-19) ────────────────────
 * El aviso nace marcado como enviado (así el UNIQUE sigue siendo el dedup y
 * dos barridos a la vez no lo duplican). Si el correo no sale, se le quita la
 * marca (`sent_at = NULL`) y el siguiente barrido lo reintenta —antes de los
 * avisos nuevos del día— con los datos de ESE día y solo si todavía aplica:
 * si el negocio ya pagó o el plazo ya pasó, no se manda.
 */
@Injectable()
export class BillingDailyJob {
  private readonly logger = new Logger(BillingDailyJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(MAILER) private readonly mailer: MailerPort,
  ) {}

  async run(now: Date): Promise<void> {
    // Primero lo que ayer no salió: lo que falle hoy espera a mañana.
    await this.retryPendingNotices(now);
    const tocados = new Set<string>([
      ...(await this.expireTrials(now)),
      ...(await this.openGrace(now)),
      ...(await this.expireGrace(now)),
    ]);
    await this.sendReminders(now);
    await this.invalidateCaches([...tocados]);
    this.logger.log(`Barrido diario de billing: ${tocados.size} suscripciones movidas`);
  }

  /** trialing con el trial vencido → free. */
  async expireTrials(now: Date): Promise<string[]> {
    const vencidas = await this.buscar({ status: "trialing", trialEndsAt: { lte: now } });
    const negocios = await this.negociosDe(vencidas);
    const tocados: string[] = [];

    for (const sub of vencidas) {
      const movida = await this.transicionar(sub, { status: "free" }, "trialing", now, negocios, {
        kind: "trial_ended",
        template: "trial-ended",
        anchorAt: sub.trialEndsAt ?? now,
      });
      if (movida) {
        tocados.push(sub.tenantId);
      }
    }
    return tocados;
  }

  /**
   * active con el vencimiento pasado → past_due con 10 días de gracia del
   * calendario del NEGOCIO — o directo a canceled si el cliente ya pidió no
   * renovar: su período pagado se respetó completo y no hay nada que cobrar.
   */
  async openGrace(now: Date): Promise<string[]> {
    const vencidas = await this.buscar({ status: "active", dueAt: { lte: now } });
    const negocios = await this.negociosDe(vencidas);
    const tocados: string[] = [];

    for (const sub of vencidas) {
      const negocio = negocios.get(sub.tenantId);
      const tz = negocio?.timezone ?? "UTC";

      if (sub.cancelAtPeriodEnd) {
        const movida = await this.transicionar(
          sub,
          { status: "canceled" },
          "active",
          now,
          negocios,
          null,
        );
        if (movida) {
          tocados.push(sub.tenantId);
        }
        continue;
      }

      // La fecha LEGIBLE del vencimiento: el instante guardado es límite
      // abierto (arranque del día siguiente), su día es el del ms anterior.
      const fechaVencimiento = localCalendarDate(tz, new Date((sub.dueAt ?? now).getTime() - 1));
      const movida = await this.transicionar(
        sub,
        { status: "past_due", graceEndsAt: graceEndsAt(fechaVencimiento, tz) },
        "active",
        now,
        negocios,
        {
          kind: "past_due",
          template: "payment-past-due",
          anchorAt: sub.dueAt ?? now,
          vars: { deadline: fechaVencimiento, daysLeft: String(GRACE_DAYS) },
        },
      );
      if (movida) {
        tocados.push(sub.tenantId);
      }
    }
    return tocados;
  }

  /** past_due con la gracia vencida → free (el "día 11"). */
  async expireGrace(now: Date): Promise<string[]> {
    const vencidas = await this.buscar({ status: "past_due", graceEndsAt: { lte: now } });
    const negocios = await this.negociosDe(vencidas);
    const tocados: string[] = [];

    for (const sub of vencidas) {
      const movida = await this.transicionar(sub, { status: "free" }, "past_due", now, negocios, {
        kind: "downgraded",
        template: "plan-downgraded",
        anchorAt: sub.graceEndsAt ?? now,
      });
      if (movida) {
        tocados.push(sub.tenantId);
      }
    }
    return tocados;
  }

  /** Los avisos preventivos: T-3 del trial, T-7 y T-3 del vencimiento, T-3 de la gracia. */
  async sendReminders(now: Date): Promise<void> {
    const en3d = new Date(now.getTime() + 3 * DIA_MS);
    const en7d = new Date(now.getTime() + 7 * DIA_MS);

    const proximas = await this.prisma.withBillingAdminContext((tx) =>
      tx.tenantSubscription.findMany({
        where: {
          tenant: NO_INTERNA,
          OR: [
            { status: "trialing", trialEndsAt: { gt: now, lte: en3d } },
            { status: "active", dueAt: { gt: now, lte: en7d } },
            { status: "past_due", graceEndsAt: { gt: now, lte: en3d } },
          ],
        },
        include: { plan: { select: { name: true } } },
      }),
    );
    const negocios = await this.negociosDe(proximas as SubAfectada[]);

    for (const sub of proximas as SubAfectada[]) {
      const negocio = negocios.get(sub.tenantId);
      const tz = negocio?.timezone ?? "UTC";

      if (sub.status === "trialing" && sub.trialEndsAt) {
        await this.avisar(sub, negocios, {
          kind: "trial_ending",
          template: "trial-ending",
          anchorAt: sub.trialEndsAt,
          vars: {
            deadline: localCalendarDate(tz, new Date(sub.trialEndsAt.getTime() - 1)),
            daysLeft: String(this.diasHasta(sub.trialEndsAt, now)),
          },
        });
      }

      if (sub.status === "active" && sub.dueAt) {
        const deadline = localCalendarDate(tz, new Date(sub.dueAt.getTime() - 1));
        await this.avisar(sub, negocios, {
          kind: "due_soon_7",
          template: "payment-due-soon",
          anchorAt: sub.dueAt,
          vars: { deadline },
        });
        if (sub.dueAt.getTime() - now.getTime() <= 3 * DIA_MS) {
          await this.avisar(sub, negocios, {
            kind: "due_soon_3",
            template: "payment-due-soon",
            anchorAt: sub.dueAt,
            vars: { deadline },
          });
        }
      }

      if (sub.status === "past_due" && sub.graceEndsAt) {
        await this.avisar(sub, negocios, {
          kind: "grace_ending",
          template: "payment-past-due",
          anchorAt: sub.graceEndsAt,
          vars: {
            deadline: localCalendarDate(tz, new Date(sub.graceEndsAt.getTime() - 1)),
            daysLeft: String(this.diasHasta(sub.graceEndsAt, now)),
          },
        });
      }
    }
  }

  /**
   * F10-SEC2-19 — reintenta los avisos cuyo correo no salió, si todavía
   * aplican. Cada uno se reclama antes de mandarlo (`sent_at` de NULL a
   * ahora); si vuelve a fallar, queda pendiente otra vez.
   */
  async retryPendingNotices(now: Date): Promise<void> {
    const pendientes = await this.prisma.withBillingAdminContext((tx) =>
      tx.billingNotification.findMany({
        // Solo lo reciente: lo de hace más de un mes ya no le sirve a nadie.
        where: {
          sentAt: null,
          anchorAt: { gt: new Date(now.getTime() - 30 * DIA_MS) },
          subscription: { tenant: NO_INTERNA },
        },
        include: { subscription: { include: { plan: { select: { name: true } } } } },
      }),
    );
    if (pendientes.length === 0) {
      return;
    }
    const negocios = await this.negociosDe(pendientes.map((p) => p.subscription as SubAfectada));

    for (const pendiente of pendientes) {
      const sub = pendiente.subscription as SubAfectada;
      const tz = negocios.get(sub.tenantId)?.timezone ?? "UTC";
      const aviso = this.avisoVigente(pendiente.kind, pendiente.anchorAt, sub, tz, now);
      if (!aviso) {
        continue;
      }
      const destinatario = await this.prisma.withTenantContext(pendiente.tenantId, async (tx) => {
        const { count } = await tx.billingNotification.updateMany({
          where: { id: pendiente.id, sentAt: null },
          data: { sentAt: now },
        });
        return count === 0 ? null : this.destinatarioDe(tx, pendiente.tenantId);
      });
      if (!destinatario) {
        continue;
      }
      const salio = await this.enviar(destinatario, sub, negocios, aviso);
      if (!salio) {
        await this.dejarPendiente(pendiente.tenantId, { id: pendiente.id });
      }
    }
  }

  async invalidateCaches(tenantIds: string[]): Promise<void> {
    for (const tenantId of tenantIds) {
      await this.entitlements.invalidate(tenantId);
    }
  }

  // ── Piezas internas ─────────────────────────────────────────────────────

  private buscar(where: Prisma.TenantSubscriptionWhereInput): Promise<SubAfectada[]> {
    return this.prisma.withBillingAdminContext((tx) =>
      tx.tenantSubscription.findMany({
        where: { ...where, tenant: NO_INTERNA },
        include: { plan: { select: { name: true } } },
      }),
    ) as Promise<SubAfectada[]>;
  }

  /** Los nombres y zonas de los negocios afectados — `tenants` no lleva RLS. */
  private async negociosDe(subs: SubAfectada[]): Promise<Map<string, Negocio>> {
    if (subs.length === 0) {
      return new Map();
    }
    const filas = await this.prisma.tenant.findMany({
      where: { id: { in: [...new Set(subs.map((s) => s.tenantId))] } },
      select: { id: true, name: true, timezone: true },
    });
    return new Map(filas.map((f) => [f.id, f]));
  }

  /**
   * La transición idempotente: `updateMany WHERE status=esperado`. Un count
   * de 0 significa que otra pasada ya la hizo — ni audit ni aviso dobles.
   */
  private async transicionar(
    sub: SubAfectada,
    data: Prisma.TenantSubscriptionUpdateManyMutationInput,
    statusEsperado: string,
    _now: Date,
    negocios: Map<string, Negocio>,
    aviso: {
      kind: string;
      template: MailTemplate;
      anchorAt: Date;
      vars?: Record<string, string>;
    } | null,
  ): Promise<boolean> {
    const resultado = await this.prisma.withTenantContext(sub.tenantId, async (tx) => {
      const { count } = await tx.tenantSubscription.updateMany({
        where: { tenantId: sub.tenantId, status: statusEsperado },
        data,
      });
      if (count === 0) {
        return null;
      }
      // Audit SIN userId: la transición es del sistema, no de una persona.
      await this.auditService.record(tx, {
        tenantId: sub.tenantId,
        action: "billing.status_changed",
        resourceType: "subscription",
        resourceId: sub.id,
        before: { status: statusEsperado },
        after: { status: String(data.status) },
      });
      return { movida: true };
    });

    if (resultado && aviso) {
      await this.avisar(sub, negocios, aviso);
    }
    return resultado !== null;
  }

  /**
   * El aviso con dedup: INSERT primero (el UNIQUE manda), mail después. Si el
   * correo no sale, queda pendiente para el siguiente barrido (F10-SEC2-19).
   */
  private async avisar(
    sub: SubAfectada,
    negocios: Map<string, Negocio>,
    aviso: { kind: string; template: MailTemplate; anchorAt: Date; vars?: Record<string, string> },
  ): Promise<void> {
    const destinatario = await this.prisma
      .withTenantContext(sub.tenantId, async (tx) => {
        await tx.billingNotification.create({
          data: {
            tenantId: sub.tenantId,
            subscriptionId: sub.id,
            kind: aviso.kind,
            anchorAt: aviso.anchorAt,
          },
        });
        return this.destinatarioDe(tx, sub.tenantId);
      })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === "P2002") {
          return null; // Ya avisado: el UNIQUE hizo su trabajo.
        }
        throw error;
      });

    if (!destinatario) {
      return;
    }

    const salio = await this.enviar(destinatario, sub, negocios, aviso);
    if (!salio) {
      await this.dejarPendiente(sub.tenantId, {
        subscriptionId: sub.id,
        kind: aviso.kind,
        anchorAt: aviso.anchorAt,
      });
    }
  }

  /** Quien recibe los avisos: el primer usuario activo que administra el negocio. */
  private destinatarioDe(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.user.findFirst({
      where: {
        tenantId,
        status: "active",
        roles: {
          some: { role: { permissions: { some: { permission: { code: "tenants:manage" } } } } },
        },
      },
      orderBy: { createdAt: "asc" },
      select: { email: true, firstName: true, locale: true },
    });
  }

  /** Manda el correo y dice si salió. El mailer nunca lanza; esto tampoco. */
  private async enviar(
    destinatario: { email: string; firstName: string; locale: string },
    sub: SubAfectada,
    negocios: Map<string, Negocio>,
    aviso: { template: MailTemplate; vars?: Record<string, string> },
  ): Promise<boolean> {
    const salio = await this.mailer
      .send({
        to: destinatario.email,
        template: aviso.template,
        locale: destinatario.locale === "en" ? "en" : "es",
        vars: {
          firstName: destinatario.firstName,
          tenantName: negocios.get(sub.tenantId)?.name ?? "",
          planName: sub.plan.name,
          ...aviso.vars,
        },
      })
      .catch(() => false);
    if (!salio) {
      this.logger.warn(`No salió ${aviso.template}: queda pendiente para el siguiente barrido`);
    }
    return salio;
  }

  /** Le quita la marca al aviso: el siguiente barrido lo reintenta. */
  private async dejarPendiente(
    tenantId: string,
    where: Prisma.BillingNotificationWhereInput,
  ): Promise<void> {
    await this.prisma
      .withTenantContext(tenantId, (tx) =>
        tx.billingNotification.updateMany({ where, data: { sentAt: null } }),
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo dejar pendiente el aviso: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  /**
   * F10-SEC2-19 — el aviso pendiente, rehecho con los datos de HOY, o `null`
   * si ya no aplica: la suscripción cambió de estado (pagó, se degradó) o el
   * plazo del que avisa ya pasó.
   */
  private avisoVigente(
    kind: string,
    anchorAt: Date,
    sub: SubAfectada,
    tz: string,
    now: Date,
  ): { template: MailTemplate; vars?: Record<string, string> } | null {
    const mismo = (fecha: Date | null) => fecha !== null && fecha.getTime() === anchorAt.getTime();
    const fechaDe = (instante: Date) => localCalendarDate(tz, new Date(instante.getTime() - 1));
    const futuro = (instante: Date | null): instante is Date =>
      instante !== null && instante.getTime() > now.getTime();
    const reciente = now.getTime() - anchorAt.getTime() <= 7 * DIA_MS;

    switch (kind) {
      case "trial_ending":
        return sub.status === "trialing" && mismo(sub.trialEndsAt) && futuro(anchorAt)
          ? {
              template: "trial-ending",
              vars: {
                deadline: fechaDe(anchorAt),
                daysLeft: String(this.diasHasta(anchorAt, now)),
              },
            }
          : null;
      case "trial_ended":
        return sub.status === "free" && reciente ? { template: "trial-ended" } : null;
      case "due_soon_7":
      case "due_soon_3":
        return sub.status === "active" && mismo(sub.dueAt) && futuro(anchorAt)
          ? { template: "payment-due-soon", vars: { deadline: fechaDe(anchorAt) } }
          : null;
      case "past_due":
        return sub.status === "past_due" && mismo(sub.dueAt) && futuro(sub.graceEndsAt)
          ? {
              template: "payment-past-due",
              vars: {
                deadline: fechaDe(anchorAt),
                daysLeft: String(this.diasHasta(sub.graceEndsAt, now)),
              },
            }
          : null;
      case "grace_ending":
        return sub.status === "past_due" && mismo(sub.graceEndsAt) && futuro(anchorAt)
          ? {
              template: "payment-past-due",
              vars: {
                deadline: fechaDe(anchorAt),
                daysLeft: String(this.diasHasta(anchorAt, now)),
              },
            }
          : null;
      case "downgraded":
        return sub.status === "free" && reciente ? { template: "plan-downgraded" } : null;
      default:
        return null;
    }
  }

  private diasHasta(deadline: Date, now: Date): number {
    return Math.max(0, Math.ceil((deadline.getTime() - now.getTime()) / DIA_MS));
  }
}
