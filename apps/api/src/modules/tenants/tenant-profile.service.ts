import { Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import {
  addressAsksRegion,
  businessTypeSchema,
  isAddressRegionCode,
  isPostalCode,
  isTaxId,
  type ModuleKey,
  normalizePostalCode,
  normalizeTaxId,
} from "@sellpoint/shared";
import type { Prisma } from "../../generated/prisma/client";
import { HASHER, type HashPort } from "../../infrastructure/crypto/hash.port";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { EntitlementsService } from "../billing/entitlements.service";
import { PlanRequiredException } from "../billing/plan-required.exception";
import type { UpdateTenantDto } from "./dto/update-tenant.dto";
import { ensureTraitRoles } from "./role-catalog";
import { TaxSettingsService } from "./tax-settings.service";
import { TENANT_SELECT, type TenantBlock, toTenantBlock } from "./tenant.types";

/**
 * Los interruptores del negocio que son un DERECHO: cada uno se enciende solo
 * con su módulo (F9-RESTO-32 y F10-VARIANT-08).
 */
const SWITCH_MODULES = [
  ["usesRestaurant", "restaurant"],
  ["usesVariants", "variants"],
] as const satisfies readonly (readonly [keyof UpdateTenantDto, ModuleKey])[];

/**
 * F1-WEB-ONBOARD: perfil del tenant propio (`GET/PATCH /tenants/me`,
 * `POST /tenants/me/complete-onboarding`). CERO SQL directo — mismo molde
 * que `UsersService`/`TenantsService`.
 *
 * `tenants` NO tiene RLS (design §"tenants NO lleva RLS": su `id` ES el
 * tenant, no una columna `tenant_id` — ver migración
 * `20260806171516_enable_rls_tenant_isolation`). Igual se abre
 * `withTenantContext` acá: `audit_logs` SÍ tiene RLS, y `AuditService.record`
 * exige correr dentro de una tx con `app.tenant_id` seteado.
 */
@Injectable()
export class TenantProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly taxSettings: TaxSettingsService,
    @Inject(HASHER) private readonly hasher: HashPort,
    private readonly entitlements: EntitlementsService,
  ) {}

  async getProfile(actor: AuthUser): Promise<TenantBlock> {
    const row = await this.prisma.withTenantContext(actor.tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: actor.tenantId },
        select: TENANT_SELECT,
      }),
    );

    return toTenantBlock(row);
  }

  async update(actor: AuthUser, dto: UpdateTenantDto, meta: RequestMeta): Promise<TenantBlock> {
    // F4-DISC: el PIN se hashea ANTES de la transacción (argon2 tarda ~50 ms
    // y no hay por qué alargar el lock) y no se guarda ni se audita en claro.
    const { discountCode, ...resto } = dto;
    this.assertBusinessType(dto);
    await this.assertSwitchModules(actor, dto);
    const pin =
      discountCode === undefined
        ? {}
        : discountCode === null
          ? { discountCodeHash: null, discountCodeSetAt: null }
          : {
              discountCodeHash: await this.hasher.hash(discountCode),
              discountCodeSetAt: new Date(),
            };
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      // S13: el tipo de antes decide si el negocio GANA el rasgo de venta en
      // mesa (solo entonces nace el Mesero). Solo se lee si el tipo viene.
      const tipoAnterior =
        dto.businessType === undefined
          ? null
          : ((
              await tx.tenant.findUniqueOrThrow({
                where: { id: actor.tenantId },
                select: { businessType: true },
              })
            ).businessType ?? null);
      const data = {
        ...(await this.conRegistroFiscalValidado(
          tx,
          actor.tenantId,
          await this.conDireccionValidada(tx, actor.tenantId, resto),
        )),
        ...pin,
      };
      const updated = await tx.tenant.update({
        where: { id: actor.tenantId },
        data,
        select: TENANT_SELECT,
      });

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "tenant.updated",
        resourceType: "tenant",
        resourceId: actor.tenantId,
        // El PIN nunca queda en la bitácora: solo que se puso o se quitó.
        after: {
          ...resto,
          ...(discountCode !== undefined && {
            discountCode: discountCode === null ? null : "[set]",
          }),
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      // F10-TIPS-REG (S13): un tipo que atiende en mesa trae el rol «Mesero»,
      // si el negocio todavía no lo tiene (misma función que el alta). Va en
      // la MISMA transacción que el cambio. Nunca se borra: cambiar a otro
      // tipo deja el rol como está, que el negocio puede haber asignado.
      if (dto.businessType != null) {
        for (const rol of await ensureTraitRoles(
          tx,
          actor.tenantId,
          dto.businessType,
          undefined,
          tipoAnterior,
        )) {
          await this.auditService.record(tx, {
            tenantId: actor.tenantId,
            userId: actor.userId,
            action: "role.waiter_provisioned",
            resourceType: "role",
            resourceId: rol.id,
            after: { name: rol.name, systemKey: rol.systemKey },
            ip: meta.ip,
            userAgent: meta.userAgent,
          });
        }
      }

      return toTenantBlock(updated);
    });
  }

  /**
   * F10-BIZTYPE-03: el tipo de negocio es un código de la lista GENERAL o
   * `null` (lo quita). Un código inventado rebota con 422 antes de abrir la
   * transacción; no mandarlo no lo toca. El país no cuenta aquí: su lista solo
   * ordena lo que ve la pantalla.
   */
  private assertBusinessType(dto: UpdateTenantDto): void {
    if (dto.businessType == null) return;
    if (!businessTypeSchema.safeParse(dto.businessType).success) {
      throw new UnprocessableEntityException({ message: "tenants.invalid_business_type" });
    }
  }

  /**
   * F9-RESTO-32 y F10-VARIANT-08: encender un interruptor de módulo («Usar
   * mesas y cuentas», «Usar modelos con tallas y colores») exige que el
   * negocio TENGA su módulo, por su plan (desde Plus) o pactado desde el
   * backoffice; si no, el mismo 402 que `@RequiresModule`
   * (`billing.module_not_enabled`). Solo se pregunta al ENCENDER: apagarlo
   * siempre se puede —el asistente lo manda en `false` a negocios de
   * cualquier plan— y no borra nada. Va antes de la transacción, como el tipo
   * de negocio: un 402 no abre nada. Los módulos se resuelven UNA vez aunque
   * el PATCH encienda los dos.
   */
  private async assertSwitchModules(actor: AuthUser, dto: UpdateTenantDto): Promise<void> {
    const pedidos = SWITCH_MODULES.filter(([campo]) => dto[campo] === true);
    if (pedidos.length === 0) return;
    const { modules } = await this.entitlements.resolve(actor.tenantId);
    for (const [, modulo] of pedidos) {
      if (!modules.includes(modulo)) {
        throw new PlanRequiredException("billing.module_not_enabled", { module: modulo });
      }
    }
  }

  /**
   * F4-TAX-18 + F1-ADDR-03: la región y el código postal viajan CON el país.
   * Si el body trae país, la región es la que el body diga (o null: cambiar
   * de país nunca arrastra la región del anterior). Si trae solo región o CP,
   * se validan contra el país guardado. Una región ajena al país, o para un
   * país cuya dirección no la pide (`addressAsksRegion`: México, Canadá y
   * Estados Unidos), rebota con 422 — antes solo entraban las de Canadá y
   * Estados Unidos, porque la región nació fiscal; la de México es postal. Un
   * CP que no cumple la regla del país rebota igual, y el que cumple se
   * guarda NORMALIZADO (`M5V 3L9`, nunca `m5v3l9`). El DTO no puede decidir
   * nada de esto porque no ve el país guardado.
   */
  private async conDireccionValidada(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: UpdateTenantDto,
  ): Promise<UpdateTenantDto> {
    if (dto.country === undefined && dto.region === undefined && dto.postalCode == null) return dto;
    const country =
      dto.country ??
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { country: true } }))
        .country;
    if (
      dto.region != null &&
      !(addressAsksRegion(country) && isAddressRegionCode(country, dto.region))
    ) {
      throw new UnprocessableEntityException({ message: "tenants.tax_invalid_region" });
    }
    let data = dto.country === undefined ? dto : { ...dto, region: dto.region ?? null };
    if (dto.postalCode != null) {
      const postalCode = normalizePostalCode(country, dto.postalCode);
      if (!isPostalCode(country, postalCode)) {
        throw new UnprocessableEntityException({ message: "tenants.invalid_postal_code" });
      }
      data = { ...data, postalCode: postalCode === "" ? null : postalCode };
    }
    return data;
  }

  /**
   * F1-TAXID-02 — el registro fiscal se normaliza y se valida contra el país
   * del PATCH (el wizard manda los dos juntos) o, si no viene, el guardado; y
   * SOLO cuando viene: lo ya guardado no se exige hasta que se toque, así un
   * RFC viejo mal tecleado no impide cambiar el teléfono. Se guarda
   * NORMALIZADO (`123456789rt0001` → `123456789 RT0001`), como el CP. La regla
   * vive en shared (`isTaxId`) y es la misma que valida el web: paridad.
   */
  private async conRegistroFiscalValidado(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: UpdateTenantDto,
  ): Promise<UpdateTenantDto> {
    if (dto.taxId === undefined || dto.taxId === null) return dto;
    const country =
      dto.country ??
      (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { country: true } }))
        .country;
    const taxId = normalizeTaxId(country, dto.taxId);
    if (!isTaxId(country, taxId)) {
      throw new UnprocessableEntityException({ message: "tenants.invalid_tax_id" });
    }
    return { ...dto, taxId };
  }

  /**
   * Idempotente por construcción: escribir `onboarded: true` sobre un tenant
   * que ya lo tiene en `true` no revienta nada — mismo criterio que
   * `UsersService.updateLocale` con un locale igual al actual.
   */
  async completeOnboarding(actor: AuthUser, meta: RequestMeta): Promise<TenantBlock> {
    return this.prisma.withTenantContext(actor.tenantId, async (tx) => {
      // F4-TAX-19: el catálogo fiscal nace ANTES de marcar el onboarding y en
      // la misma tx — si algo falla no quedan grupos huérfanos ni un negocio
      // «incorporado» sin impuestos — y el bloque que vuelve ya trae el modo
      // sembrado. La siembra es idempotente: la segunda vez devuelve null.
      const { country, region } = await tx.tenant.findUniqueOrThrow({
        where: { id: actor.tenantId },
        select: { country: true, region: true },
      });
      const siembra = await this.taxSettings.sembrar(tx, actor.tenantId, country, region);

      const updated = await tx.tenant.update({
        where: { id: actor.tenantId },
        data: { onboarded: true },
        select: TENANT_SELECT,
      });

      await this.auditService.record(tx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        action: "tenant.onboarded",
        resourceType: "tenant",
        resourceId: actor.tenantId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      if (siembra) {
        await this.auditService.record(tx, {
          tenantId: actor.tenantId,
          userId: actor.userId,
          action: "tenant.taxes.seeded",
          resourceType: "tenant",
          resourceId: actor.tenantId,
          after: { country, region, ...siembra },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }

      return toTenantBlock(updated);
    });
  }
}
