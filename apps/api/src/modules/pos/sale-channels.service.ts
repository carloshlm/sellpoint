import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  SALE_CHANNELS_MAX,
  type SaleChannel,
  type SaleChannelBrief,
  type SaleChannelKind,
} from "@sellpoint/shared";
import { restriccionViolada } from "../../common/prisma/unique-violation";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { AuthUser } from "../auth/types/auth-user";
import type {
  CreateSaleChannelDto,
  ListSaleChannelsQuery,
  UpdateSaleChannelDto,
} from "./dto/sale-channel.dto";

/** Las columnas que devuelve el catálogo: nada de auditoría ni de tenant. */
const SELECT_CANAL = {
  id: true,
  name: true,
  kind: true,
  defaultPaymentMethod: true,
  isDefault: true,
  isActive: true,
  sortOrder: true,
} as const satisfies Prisma.SaleChannelSelect;

type FilaCanal = Prisma.SaleChannelGetPayload<{ select: typeof SELECT_CANAL }>;

/**
 * Quién LEE los canales (invariante 7): quien vende (`pos:sell`), quien ve el
 * historial (`pos:view`), quien lee los reportes (`reports:read`: el filtro
 * «Canal» de Ventas, F10-CHANNEL-10) y quien los administra (`tenants:manage`,
 * la tarjeta de Mi perfil). Vive aquí y no en `@RequirePermissions` porque el
 * guard solo sabe exigir TODOS los permisos y esta regla es «cualquiera».
 */
export function assertCanReadSaleChannels(user: AuthUser): void {
  if (
    user.permissions.includes("pos:sell") ||
    user.permissions.includes("pos:view") ||
    user.permissions.includes("reports:read") ||
    user.permissions.includes("tenants:manage")
  ) {
    return;
  }
  throw new ForbiddenException({ message: "auth.forbidden" });
}

/**
 * F10-CHANNEL-03 — el catálogo de canales de venta del negocio (molde:
 * `ExpenseCategoriesService`). Todo dentro de `withTenantContext`, con
 * `tenantId` en el WHERE además de la RLS.
 *
 * Tres reglas propias:
 * 1. **A lo más uno por omisión.** Marcar uno desmarca el anterior en la MISMA
 *    transacción, antes de escribir: el UNIQUE parcial de la base valida fila
 *    por fila, así que el orden es apagar y después prender.
 * 2. **Un canal desactivado no es el por omisión.** La caja solo usa canales
 *    activos: desactivar el por omisión deja al negocio sin por omisión, y
 *    pedir los dos a la vez (por omisión e inactivo) es un 422.
 * 3. **Un canal en uso no se borra.** La FK RESTRICT de la venta y de la
 *    cotización rebota y se responde 409 `pos.channel_in_use`: se desactiva, y
 *    el reporte sigue mostrando su nombre.
 */
@Injectable()
export class SaleChannelsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthUser, query: ListSaleChannelsQuery): Promise<SaleChannel[]> {
    assertCanReadSaleChannels(user);
    const filas = await this.prisma.withTenantContext(user.tenantId, (tx) =>
      tx.saleChannel.findMany({
        where: {
          tenantId: user.tenantId,
          ...(query.active !== undefined && { isActive: query.active }),
        },
        select: SELECT_CANAL,
        // El orden de alta (`sort_order` crece de 10 en 10) y el nombre de
        // desempate: el selector de la caja los muestra siempre igual.
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
      }),
    );
    return filas.map(toSaleChannel);
  }

  async create(user: AuthUser, dto: CreateSaleChannelDto): Promise<SaleChannel> {
    const isActive = dto.isActive ?? true;
    const isDefault = dto.isDefault ?? false;
    assertDefaultIsActive(isDefault, isActive);

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const cuantos = await tx.saleChannel.count({ where: { tenantId: user.tenantId } });
      if (cuantos >= SALE_CHANNELS_MAX) {
        throw new UnprocessableEntityException({
          message: "pos.channels_limit",
          args: { max: SALE_CHANNELS_MAX },
        });
      }
      if (isDefault) {
        await this.desmarcarPorOmision(tx, user.tenantId);
      }
      const ultimo = await tx.saleChannel.aggregate({
        where: { tenantId: user.tenantId },
        _max: { sortOrder: true },
      });
      const creado = await conNombreUnico(() =>
        tx.saleChannel.create({
          data: {
            tenantId: user.tenantId,
            name: dto.name,
            kind: dto.kind,
            defaultPaymentMethod: dto.defaultPaymentMethod ?? null,
            isDefault,
            isActive,
            sortOrder: (ultimo._max.sortOrder ?? 0) + 10,
            createdBy: user.userId,
            updatedBy: user.userId,
          },
          select: SELECT_CANAL,
        }),
      );
      return toSaleChannel(creado);
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateSaleChannelDto): Promise<SaleChannel> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const antes = await tx.saleChannel.findFirst({
        where: { id, tenantId: user.tenantId },
        select: SELECT_CANAL,
      });
      if (antes === null) {
        throw new NotFoundException({ message: "pos.channel_not_found" });
      }
      const isActive = dto.isActive ?? antes.isActive;
      // Desactivar el por omisión lo deja de ser (regla 2); pedir los dos a la
      // vez no se acepta en silencio.
      if (dto.isDefault === true) {
        assertDefaultIsActive(true, isActive);
      }
      const isDefault = isActive ? (dto.isDefault ?? antes.isDefault) : false;
      if (isDefault && !antes.isDefault) {
        await this.desmarcarPorOmision(tx, user.tenantId);
      }
      const despues = await conNombreUnico(() =>
        tx.saleChannel.update({
          where: { id },
          data: {
            ...(dto.name !== undefined && { name: dto.name }),
            ...(dto.kind !== undefined && { kind: dto.kind }),
            ...(dto.defaultPaymentMethod !== undefined && {
              defaultPaymentMethod: dto.defaultPaymentMethod,
            }),
            isActive,
            isDefault,
            updatedBy: user.userId,
          },
          select: SELECT_CANAL,
        }),
      );
      return toSaleChannel(despues);
    });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const antes = await tx.saleChannel.findFirst({
        where: { id, tenantId: user.tenantId },
        select: { id: true },
      });
      if (antes === null) {
        throw new NotFoundException({ message: "pos.channel_not_found" });
      }
      try {
        await tx.saleChannel.delete({ where: { id } });
      } catch (error) {
        // RESTRICT desde `sales` o `quotes`: un canal en uso no se borra, se
        // desactiva (el historial lo sigue nombrando).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
          throw new ConflictException({ message: "pos.channel_in_use" });
        }
        throw error;
      }
    });
  }

  /** Apaga el por omisión que haya, ANTES de prender otro (el UNIQUE parcial valida fila por fila). */
  private async desmarcarPorOmision(tx: Prisma.TransactionClient, tenantId: string) {
    await tx.saleChannel.updateMany({
      where: { tenantId, isDefault: true },
      data: { isDefault: false },
    });
  }
}

/**
 * F10-CHANNEL-05 — el canal que alguien eligió para una venta o una
 * cotización: tiene que ser de ESTE negocio y estar activo; si no, 422
 * `pos.channel_not_available`. El `tenantId` va en el WHERE además de la RLS.
 */
export async function findAvailableChannel(
  tx: Prisma.TransactionClient,
  tenantId: string,
  channelId: string,
): Promise<SaleChannelBrief> {
  const canal = await tx.saleChannel.findFirst({
    where: { id: channelId, tenantId, isActive: true },
    select: { id: true, name: true, kind: true },
  });
  if (canal === null) {
    throw new UnprocessableEntityException({ message: "pos.channel_not_available" });
  }
  return toSaleChannelBrief(canal);
}

/**
 * El canal de algo que ya se guardó (una venta, una cotización), aunque hoy
 * esté desactivado: el historial lo sigue nombrando. Sin canal no se consulta
 * nada, así que un negocio sin canales no paga una lectura más.
 */
export async function channelBriefOf(
  tx: Prisma.TransactionClient,
  tenantId: string,
  channelId: string | null,
): Promise<SaleChannelBrief | null> {
  if (channelId === null) {
    return null;
  }
  const canal = await tx.saleChannel.findFirst({
    where: { id: channelId, tenantId },
    select: { id: true, name: true, kind: true },
  });
  return canal === null ? null : toSaleChannelBrief(canal);
}

/**
 * F10-CHANNEL-07 — los canales de un montón de ventas (una página del
 * historial, una tanda del Excel), en UNA consulta y solo si alguna tiene
 * canal: nunca una consulta por renglón, y un negocio sin canales no paga
 * ninguna. Trae también los desactivados: el historial los sigue nombrando.
 */
export async function channelsById(
  tx: Prisma.TransactionClient,
  tenantId: string,
  ids: readonly (string | null)[],
): Promise<Map<string, SaleChannelBrief>> {
  const unicos = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unicos.length === 0) {
    return new Map();
  }
  const filas = await tx.saleChannel.findMany({
    where: { tenantId, id: { in: unicos } },
    select: { id: true, name: true, kind: true },
  });
  return new Map(filas.map((f) => [f.id, toSaleChannelBrief(f)]));
}

/** Solo lo que una venta o una cotización muestran del canal: id, nombre y tipo. */
export function toSaleChannelBrief(canal: {
  id: string;
  name: string;
  kind: string;
}): SaleChannelBrief {
  return { id: canal.id, name: canal.name, kind: canal.kind as SaleChannelKind };
}

function assertDefaultIsActive(isDefault: boolean, isActive: boolean): void {
  if (isDefault && !isActive) {
    throw new UnprocessableEntityException({ message: "pos.channel_default_inactive" });
  }
}

/**
 * Corre la escritura y traduce el nombre repetido a un 409 con mensaje. El
 * UNIQUE por `lower(btrim(name))` lo decide la base: «uber eats » y «Uber
 * Eats» son el mismo canal. Cualquier otra violación sube tal cual: es un bug,
 * no un dato que la persona pueda corregir.
 */
async function conNombreUnico<T>(escribir: () => Promise<T>): Promise<T> {
  try {
    return await escribir();
  } catch (error) {
    if (restriccionViolada(error) === "sale_channels_tenant_id_name_key") {
      throw new ConflictException({ message: "pos.channel_name_taken" });
    }
    throw error;
  }
}

export function toSaleChannel(fila: FilaCanal): SaleChannel {
  return {
    id: fila.id,
    name: fila.name,
    kind: fila.kind as SaleChannelKind,
    defaultPaymentMethod: fila.defaultPaymentMethod,
    isDefault: fila.isDefault,
    isActive: fila.isActive,
    sortOrder: fila.sortOrder,
  };
}
