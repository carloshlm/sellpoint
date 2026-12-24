import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { restriccionViolada } from "../../common/prisma/unique-violation";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import type { RequestMeta } from "../auth/auth.service";
import type { AuthUser } from "../auth/types/auth-user";
import { changedAmounts } from "./amount-audit";
import { BarcodeContributionService } from "./barcode-contribution.service";
import { assertBarcodeChange, contributionOf } from "./barcode-rules";
import { assertCodeFree, lockCatalogCodes } from "./catalog-codes";
import type { CreatePresentationDto, UpdatePresentationDto } from "./dto/upsert-presentation.dto";
import { sellsFromFirstPrice } from "./first-price";
import { derivesFractionalInput } from "./products.service";

/**
 * F2-PRESENT-01 — cómo se compra y cómo se vende un producto.
 *
 * Tres invariantes que el service defiende y la DB no puede:
 *
 * 1. **`allowFractionalInput` lo DERIVA el server** de la categoría de la
 *    unidad base (`count` → solo enteros). No se confía en lo que mande el
 *    cliente salvo que lo mande explícito como override — si el default
 *    viajara desde el front, dos clientes distintos crearían presentaciones
 *    con reglas distintas para el mismo producto.
 * 2. **`isDefaultSale` es exclusivo por producto**: marcar una desmarca la
 *    anterior en la misma transacción. Dos predeterminadas dejarían al POS
 *    eligiendo al azar.
 * 3. **Se borran solo si nadie las usó** (decisión de Carlos, 2026-08-17). Una
 *    presentación recién creada con el factor equivocado se elimina de verdad;
 *    una que ya participó de una venta, no —un ticket que apunta a una
 *    presentación borrada es un agujero en el histórico—, y para esa el camino
 *    es desactivarla. Ver `assertDeletable`.
 * 4. **El producto nunca se queda sin presentación de venta preseleccionada.**
 *    Ese agujero se entra por TRES puertas —quitarle el default, desactivarla,
 *    borrarla— y las tres están tapadas. El POS de F4 no sabría qué ofrecer.
 */
@Injectable()
export class PresentationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly contribution: BarcodeContributionService,
  ) {}

  async list(user: AuthUser, productId: string) {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.findProductOrFail(tx, user, productId);
      return tx.productPresentation.findMany({
        where: { productId },
        // Mismo orden TOTAL que el detalle del producto (ver `products.service`):
        // si divergieran, la tabla saltaría según qué pantalla la haya cargado.
        orderBy: [{ factor: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      });
    });
  }

  async create(user: AuthUser, productId: string, input: CreatePresentationDto, meta: RequestMeta) {
    const hecha = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const product = await this.findProductOrFail(tx, user, productId);

      // F10-NOPRICE (Carlos, 2026-11-24): sin precio, la presentación se
      // guarda solo para compras — la caja la cobraría en $0.00. Pedir que se
      // venda, o que sea la predeterminada de venta, sin precio se rechaza.
      // Un cero ESCRITO sí cuenta como precio: es una decisión, no un olvido.
      const sellable = input.isSellable ?? input.price !== undefined;
      if (input.price === undefined && (sellable || input.isDefaultSale)) {
        throw priceRequired(input.name);
      }

      // F10-PRESCODE: ningún código del negocio se repite (`catalog-codes.ts`).
      if (input.code !== undefined || input.barcode !== undefined) {
        await lockCatalogCodes(tx, user.tenantId);
      }
      if (input.code !== undefined) {
        await assertCodeFree(tx, user.tenantId, input.code, {
          como: "code",
          productId,
          presentationId: null,
        });
      }
      if (input.barcode !== undefined) {
        await assertCodeFree(tx, user.tenantId, input.barcode, {
          como: "barcode",
          productId,
          presentationId: null,
        });
      }

      try {
        if (input.isDefaultSale) {
          await this.clearDefault(tx, productId);
        }

        const presentation = await tx.productPresentation.create({
          data: {
            tenantId: user.tenantId,
            productId,
            name: input.name,
            factor: input.factor,
            isPurchasable: input.isPurchasable,
            isSellable: sellable,
            isDefaultSale: input.isDefaultSale,
            // Override explícito o derivado de la unidad base del producto.
            allowFractionalInput:
              input.allowFractionalInput ?? derivesFractionalInput(product.baseUnit),
            barcode: input.barcode ?? null,
            code: input.code ?? null,
            price: input.price ?? null,
            cost: input.cost ?? null,
          },
        });

        await this.auditService.record(tx, {
          tenantId: user.tenantId,
          userId: user.userId,
          action: "products.presentation_create",
          resourceType: "product_presentation",
          resourceId: presentation.id,
          after: { productId, name: presentation.name },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });

        return {
          presentation,
          aporte: contributionOf(input.barcode, product.name, input.factor),
        };
      } catch (error) {
        throw translateUniqueViolation(error);
      }
    });

    await this.aportar(user, hecha.aporte);
    return hecha.presentation;
  }

  async update(
    user: AuthUser,
    productId: string,
    presentationId: string,
    input: UpdatePresentationDto,
    meta: RequestMeta,
  ) {
    const hecha = await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const product = await this.findProductOrFail(tx, user, productId);
      const current = await tx.productPresentation.findFirst({
        where: { id: presentationId, productId, tenantId: user.tenantId },
      });

      if (!current) {
        throw new NotFoundException({ message: "products.presentation_not_found" });
      }

      // Carlos (2026-10-30): se valida solo si el código CAMBIA — ver
      // `assertBarcodeChange`.
      assertBarcodeChange(input.barcode, current.barcode);

      // F10-NOPRICE: lo que se vende tiene precio. Se revisa lo que este
      // guardado CAMBIA —marcar «Se vende» o borrar el precio—, no lo que ya
      // estaba: una vendible sin precio de antes se puede editar en otra cosa,
      // y la caja la rechaza al cobrar con su propio aviso.
      const staysSellable = input.isSellable ?? current.isSellable;
      const resultingPrice = input.price !== undefined ? input.price : current.price;
      const turnsSellable = input.isSellable === true && !current.isSellable;
      const clearsPrice = input.price === null && current.price !== null;
      if (staysSellable && resultingPrice === null && (turnsSellable || clearsPrice)) {
        throw priceRequired(input.name ?? current.name);
      }

      // F10-PRESCODE: solo lo que CAMBIA se revisa contra los demás códigos —
      // reenviar el mismo código en cada guardado no puede chocar consigo.
      const cambiaCodigo = input.code !== undefined && input.code !== current.code;
      const cambiaBarras = input.barcode !== undefined && input.barcode !== current.barcode;
      if (cambiaCodigo || cambiaBarras) {
        await lockCatalogCodes(tx, user.tenantId);
      }
      if (cambiaCodigo && input.code) {
        await assertCodeFree(tx, user.tenantId, input.code, {
          como: "code",
          productId,
          presentationId,
        });
      }
      if (cambiaBarras && input.barcode) {
        await assertCodeFree(tx, user.tenantId, input.barcode, {
          como: "barcode",
          productId,
          presentationId,
        });
      }

      // Quitarle el default al ÚNICO default dejaría al producto sin
      // presentación preseleccionada y el POS no sabría qué ofrecer.
      if (input.isDefaultSale === false && current.isDefaultSale) {
        throw new ConflictException({ message: "products.default_presentation_required" });
      }

      // Desactivarla es el MISMO agujero por otra puerta: la marca de default
      // sobreviviría apuntando a una presentación que no se puede vender.
      if (input.isActive === false && current.isDefaultSale) {
        throw new ConflictException({ message: "products.default_presentation_required" });
      }

      try {
        if (input.isDefaultSale === true && !current.isDefaultSale) {
          await this.clearDefault(tx, productId);
        }

        const presentation = await tx.productPresentation.update({
          where: { id: presentationId },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.factor !== undefined ? { factor: input.factor } : {}),
            ...(input.isPurchasable !== undefined ? { isPurchasable: input.isPurchasable } : {}),
            ...sellsFromFirstPrice(current, input.price),
            ...(input.isSellable !== undefined ? { isSellable: input.isSellable } : {}),
            ...(input.isDefaultSale !== undefined ? { isDefaultSale: input.isDefaultSale } : {}),
            ...(input.allowFractionalInput !== undefined
              ? { allowFractionalInput: input.allowFractionalInput }
              : {}),
            ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
            ...(input.code !== undefined ? { code: input.code } : {}),
            ...(input.price !== undefined ? { price: input.price } : {}),
            ...(input.cost !== undefined ? { cost: input.cost } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          },
        });

        const amounts = changedAmounts(current, presentation);
        await this.auditService.record(tx, {
          tenantId: user.tenantId,
          userId: user.userId,
          action: "products.presentation_update",
          resourceType: "product_presentation",
          resourceId: presentationId,
          before: { name: current.name, isActive: current.isActive, ...amounts.before },
          after: { name: presentation.name, isActive: presentation.isActive, ...amounts.after },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });

        const cambio = input.barcode !== undefined && input.barcode !== current.barcode;
        return {
          presentation,
          aporte: cambio ? contributionOf(input.barcode, product.name, presentation.factor) : null,
        };
      } catch (error) {
        throw translateUniqueViolation(error);
      }
    });

    await this.aportar(user, hecha.aporte);
    return hecha.presentation;
  }

  /** El aporte al catálogo compartido, si lo hay. `contribute` no lanza nunca. */
  private async aportar(user: AuthUser, aporte: ReturnType<typeof contributionOf>): Promise<void> {
    if (aporte !== null) {
      await this.contribution.contribute(user.tenantId, user.locale, [aporte]);
    }
  }

  /**
   * F2-PRESENT — borrado real, condicionado.
   *
   * El caso que lo motiva: cargar "Bolsa 2 kg" con factor 1000 por error.
   * Desactivarla la dejaría para siempre en la lista, gris, sin haber servido
   * nunca para nada.
   */
  async remove(
    user: AuthUser,
    productId: string,
    presentationId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.prisma.withTenantContext(user.tenantId, async (tx) => {
      await this.findProductOrFail(tx, user, productId);

      const current = await tx.productPresentation.findFirst({
        where: { id: presentationId, productId },
        select: { id: true, name: true, isDefaultSale: true },
      });

      if (!current) {
        throw new NotFoundException({ message: "products.presentation_not_found" });
      }

      if (current.isDefaultSale) {
        // Marcar otra como predeterminada primero; recién ahí esta se puede ir.
        throw new ConflictException({ message: "products.default_presentation_required" });
      }

      const total = await tx.productPresentation.count({ where: { productId } });
      if (total <= 1) {
        throw new ConflictException({ message: "products.last_presentation" });
      }

      await this.assertDeletable(tx, presentationId);

      await tx.productPresentation.delete({ where: { id: presentationId } });

      await this.auditService.record(tx, {
        tenantId: user.tenantId,
        userId: user.userId,
        action: "products.presentation_delete",
        resourceType: "product_presentation",
        resourceId: presentationId,
        before: { name: current.name },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }

  /**
   * ¿Alguien ya usó esta presentación? Punto ÚNICO de extensión: hoy no hay
   * ninguna tabla que la referencie —`stock_by_warehouse` cuelga del producto,
   * no de la presentación—, así que no hay nada que chequear todavía.
   *
   * **F3 y F4 agregan su chequeo ACÁ**, no en el `remove`: los movimientos de
   * inventario y las líneas de venta van a apuntar a `product_presentations`, y
   * a partir de ese momento borrar una usada rompe el histórico. Cuando eso
   * pase, este método lanza 409 `products.presentation_in_use` y la UI ofrece
   * desactivar en lugar de borrar.
   */
  /**
   * F3-GUARDS-01 — una presentación con la que YA se capturó no se borra.
   *
   * El kardex tiene que poder seguir explicando en qué presentación se capturó
   * cada línea ("3 Caja ×12"). Borrarla dejaría movimientos que nadie puede
   * reinterpretar — y por eso la FK de F3-DB-01 es `Restrict`: esto es la
   * puerta amable, el FK es la red.
   *
   * La salida no destructiva existe y el mensaje la nombra: DESACTIVARLA la
   * saca de los formularios sin tocar la historia.
   */
  private async assertDeletable(
    tx: Prisma.TransactionClient,
    presentationId: string,
  ): Promise<void> {
    const movimientos = await tx.stockMovement.count({ where: { presentationId } });
    if (movimientos > 0) {
      throw new ConflictException({ message: "products.presentation_in_use" });
    }
  }

  private async clearDefault(tx: Prisma.TransactionClient, productId: string): Promise<void> {
    await tx.productPresentation.updateMany({
      where: { productId, isDefaultSale: true },
      data: { isDefaultSale: false },
    });
  }

  private async findProductOrFail(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    productId: string,
  ): Promise<{ id: string; baseUnit: string; name: string }> {
    const product = await tx.product.findFirst({
      where: { id: productId, tenantId: user.tenantId },
      select: { id: true, baseUnit: true, name: true },
    });

    if (!product) {
      throw new NotFoundException({ message: "products.not_found" });
    }

    return product;
  }
}

/**
 * Tres unique distintos con mensajes distintos: repetir el NOMBRE dentro de un
 * producto no es lo mismo que repetir un CÓDIGO DE BARRAS o un CÓDIGO INTERNO
 * en todo el negocio, y el usuario necesita saber cuál de los tres le pasó.
 *
 * El código de barras se pregunta PRIMERO: el nombre de su índice
 * (`…_barcode_key`) también contiene «code». El del código interno solo se
 * alcanza si dos guardados empatan después de `catalog-codes.ts`, que ya dio
 * el mensaje con nombre y apellido.
 */
function translateUniqueViolation(error: unknown): unknown {
  const restriccion = restriccionViolada(error);
  if (restriccion === null) {
    return error;
  }
  if (restriccion.includes("barcode")) {
    return new ConflictException({ message: "products.barcode_taken" });
  }
  if (restriccion.includes("code")) {
    return new ConflictException({ message: "products.code_taken" });
  }
  return new ConflictException({ message: "products.presentation_name_taken" });
}

/** F10-NOPRICE — el aviso de «Ponle precio a «Bistec 10Kg» para venderla.». */
function priceRequired(name: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: "products.presentation_price_required",
    args: { name },
  });
}
