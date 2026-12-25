import { Body, Controller, Get, Patch, Post, Query, Req, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { hasValidQuantityScale, normalizeLotCode, QUANTITY_MAX } from "@sellpoint/shared";
import type { Request, Response } from "express";
import { z } from "zod";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresFeature } from "../billing/decorators/requires-feature.decorator";
import {
  type ExpiredExitsDto,
  type ExpiringExportQueryDto,
  type ExpiringQueryDto,
  expiredExitsSchema,
  expiringExportQuerySchema,
  expiringQuerySchema,
  type ProductLotsQueryDto,
  productLotsQuerySchema,
} from "./dto/lots-query.dto";
import { ExpiredExitsService } from "./expired-exits.service";
import { InventoryExportService } from "./inventory-export.service";
import { LotsService } from "./lots.service";

/**
 * F3-LOTS-02 — las dos consultas de lotes.
 *
 * Viven en el módulo de INVENTARIO aunque sus rutas cuelguen de `/products` y
 * `/warehouses`: lo que devuelven es saldo, no catálogo. Ponerlas en los
 * controllers de esos módulos obligaría a inyectarles un servicio de
 * inventario y ataría dos módulos por una sola pantalla.
 *
 * El permiso es `inventory:read` y no `products:read` por lo mismo: quien
 * puede ver el catálogo no necesariamente puede ver cuánto hay.
 */
/**
 * El código de lote entra NORMALIZADO: mayúsculas y dígitos. `product_lots`
 * tiene `@@unique([productId, lotCode])`, así que `STM01` y `stm01` serían dos
 * lotes distintos del mismo producto — existencias partidas y FEFO tratándolos
 * por separado. Se hace acá y no solo en la pantalla porque cualquier otro
 * camino al API (una importación, otro cliente) se saltaría la regla.
 *
 * El `min(1)` va DESPUÉS del transform a propósito: `"---"` normaliza a vacío,
 * y eso tiene que ser un 400 —«ese código no sirve»— y no un lote sin nombre.
 */
function lotCodeField() {
  return z.string().trim().max(64).transform(normalizeLotCode).pipe(z.string().min(1).max(64));
}

/**
 * Los dos campos que un lote mal cargado necesita corregir. `expiresAt`
 * `nullish` a propósito: `null` es "este lote no vence", que es distinto de
 * "no lo toques" (`undefined`).
 */
const updateLotSchema = z.object({
  lotCode: lotCodeField().optional(),
  expiresAt: z.iso.date().nullish(),
});

/** Cuántos lotes caben en una asignación: una caja que llegó mezclada, no un catálogo. */
const MAX_LOTS_PER_ASSIGNMENT = 20;

/**
 * Asignar lote a lo que quedó «Sin lote». Cada renglón es un lote: su código,
 * su caducidad y cuántas piezas lo llevan, en unidad base. La caducidad es
 * OBLIGATORIA: un lote nuevo no nace sin ella (la misma regla de las
 * entradas), y en uno que ya existe tiene que coincidir con la suya.
 *
 * El mismo código dos veces es un 400 y no una suma callada: quien lo
 * escribió dos veces probablemente quiso escribir dos lotes distintos.
 */
const assignLotsSchema = z
  .object({
    warehouseId: z.uuid(),
    /**
     * F10-SEC2 lote 6 (r3-9) — lo que la pantalla mostraba «Sin lote» al
     * asignar, en unidad base. Si ya no coincide con el saldo bloqueado, la
     * asignación responde 409: así un reintento (la respuesta se perdió y se
     * volvió a mandar) no reparte dos veces. Es opcional para que un cliente
     * que todavía no lo manda —una pestaña abierta con el web anterior al
     * despliegue— siga asignando como antes. Sin piso en cero: el saldo puede
     * ser negativo (F7-DB-07) y aquí solo se compara.
     */
    expectedUnlotted: z
      .number()
      .refine(hasValidQuantityScale, { message: "inventory.quantity_too_many_decimals" })
      .optional(),
    lots: z
      .array(
        z
          .object({
            lotCode: lotCodeField(),
            expiresAt: z.iso.date(),
            quantity: z
              .number()
              .positive({ message: "inventory.quantity_must_be_positive" })
              .max(QUANTITY_MAX, { message: "inventory.quantity_too_large" })
              .refine(hasValidQuantityScale, { message: "inventory.quantity_too_many_decimals" }),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_LOTS_PER_ASSIGNMENT),
  })
  .strict()
  .superRefine((value, ctx) => {
    const vistos = new Set<string>();
    value.lots.forEach((lote, index) => {
      if (vistos.has(lote.lotCode)) {
        ctx.addIssue({
          code: "custom",
          message: "inventory.lot_assign_duplicate_code",
          path: ["lots", index, "lotCode"],
        });
      }
      vistos.add(lote.lotCode);
    });
  });

@ApiTags("inventory")
@Controller()
export class LotsController {
  constructor(
    private readonly lots: LotsService,
    private readonly exports: InventoryExportService,
    private readonly expiredExits: ExpiredExitsService,
  ) {}

  @Get("products/:id/lots")
  @RequirePermissions("inventory:read")
  productLots(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(productLotsQuerySchema, "inventory.invalid_body"))
    query: ProductLotsQueryDto,
  ) {
    return this.lots.listProductLots(user, scope, id, query);
  }

  /**
   * Lo que está por vencerse. `days` es un número de días, no una fecha: la
   * pantalla ofrece 7/30/90 y así el cliente no tiene que calcular nada.
   */
  /**
   * F5-EXP-01: lo mismo en Excel. `inventory:read` y no `reports:read`: es la
   * misma lectura de la pantalla en otro formato. Lo que sí pide
   * `reports:read` son las dos columnas de dinero del final (F10-KPI-09), y
   * eso lo decide el servicio por campo, no esta puerta.
   */
  @Get("inventory/expiring/export")
  @RequirePermissions("inventory:read")
  async expiringExport(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(expiringExportQuerySchema, "inventory.invalid_body"))
    query: ExpiringExportQueryDto,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const { format, ...filtros } = query;
    const file = await this.exports.expiring(user, scope, filtros, format, getLocale(request));
    response
      .header("Content-Type", file.contentType)
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  @Get("inventory/expiring")
  @RequirePermissions("inventory:read")
  expiring(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(expiringQuerySchema, "inventory.invalid_body"))
    query: ExpiringQueryDto,
  ) {
    // `days` basura cae en los 30 del tablero y `onlyExpired` es su propio
    // filtro, no un plazo: lo decide el DTO (`dto/lots-query.dto.ts`). El
    // costo y el valor de cada fila viajan solo con `reports:read`
    // (F10-KPI-09): gating por campo, dentro del servicio.
    return this.lots.listExpiring(user, scope, query);
  }

  /**
   * F10-EXPIRED: los renglones vencidos que la persona eligió, en una salida
   * en borrador por sucursal. Los pide `inventory:movement`, como crear
   * cualquier movimiento.
   */
  @RequiresFeature("lots")
  @Post("inventory/expiring/exits")
  @RequirePermissions("inventory:movement")
  createExpiredExits(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Body(new ZodValidationPipe(expiredExitsSchema, "inventory.invalid_body"))
    dto: ExpiredExitsDto,
    @Req() request: RequestWithLocale,
  ) {
    return this.expiredExits.create(user, scope, dto.lots, getLocale(request));
  }

  @Get("warehouses/:id/locations")
  @RequirePermissions("inventory:read")
  warehouseLocations(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
  ) {
    return this.lots.listWarehouseLocations(user, scope, id);
  }

  /**
   * `inventory:movement` y no `inventory:read`: corregir una caducidad
   * REORDENA de qué partida sale la próxima venta. Es una operación de
   * inventario, aunque parezca una edición de catálogo.
   *
   * F10-SEC2 lote 6: con el alcance, porque un lote de otra sucursal se abre
   * por su id y responde lo mismo que uno que no existe (404).
   */
  @RequiresFeature("lots")
  @Patch("products/:id/lots/:lotId")
  @RequirePermissions("inventory:movement")
  updateLot(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
    @UuidParam("lotId") lotId: string,
    @Body(new ZodValidationPipe(updateLotSchema, "inventory.invalid_body"))
    dto: z.infer<typeof updateLotSchema>,
    @Req() request: Request,
  ) {
    return this.lots.updateLot(user, scope, id, lotId, dto, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }

  /**
   * Le pone lote a las piezas que quedaron «Sin lote» en una sucursal: las
   * que entraron antes de prender el control por lote. El total no cambia; el
   * kardex lo cuenta con el motivo «Asignación de lote». Mismo permiso y mismo
   * plan que editar un lote: también decide de qué partida sale la próxima
   * venta.
   */
  @RequiresFeature("lots")
  @Post("products/:id/lots/assign")
  @RequirePermissions("inventory:movement")
  assignUnlotted(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(assignLotsSchema, "inventory.invalid_body"))
    dto: z.infer<typeof assignLotsSchema>,
    @Req() request: Request,
  ) {
    return this.lots.assignUnlotted(user, scope, id, dto, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
    });
  }
}
