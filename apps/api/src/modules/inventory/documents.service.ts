import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  documentRejectsPastExpiry,
  effectiveDocumentDateField,
  endOfDayUtc,
  type InventoryDocumentStatus,
  type InventoryDocumentType,
  REASON_RULES,
  startOfDayUtc,
} from "@sellpoint/shared";
import { type InventoryDocument, Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../infrastructure/prisma/prisma.service";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import type { AuthUser } from "../auth/types/auth-user";
import { basePresentationIds } from "../products/base-unit";
import { CompositionService } from "../products/composition.service";
import { countBreakdownNames, describeCountBreakdown } from "./count-breakdown";
import { bucketKeyByCode, loadCountBuckets, sumBuckets } from "./count-buckets";
import type { ListDocumentsQueryDto, UpdateDocumentDto } from "./dto/document.dto";
import { BASE_CAPTURE, leftElsewhere, lotsLeft, nextLotForExcess, splitExcess } from "./exit-lots";
import { nextFolio } from "./folio";
import { resolveLines } from "./line-resolver";
import {
  type ExitLotOption,
  type FefoLinePlan,
  listExitLots,
  planLotsFefo,
  sourceOfPlan,
  unlottedThatGoesFirst,
} from "./lot-fefo";
import {
  assertActiveWarehouse,
  assertRecordInScope,
  assertWarehouseInScope,
  documentReadWarehouses,
} from "./warehouse-scope.helpers";

export interface CreateDraftInput {
  type: InventoryDocumentType;
  warehouseId: string;
}

/**
 * F3-DOC-03 — el ciclo de vida del documento: `draft → confirmed | canceled`.
 *
 * Quién lo CONFIRMA no vive acá: cada tipo valida distinto (una entrada por
 * factura exige costo unitario, una salida exige stock, un conteo exige
 * `inventory:manage`), así que el `confirm` es de F3-ENTRY-01, F3-EXIT-01 y
 * F3-COUNT-03. Lo que sí es común —y por eso está acá— es el sellado en sí:
 * `markConfirmed`.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly composition: CompositionService,
  ) {}

  /**
   * Crea el encabezado vacío con su folio y lo devuelve para que la pantalla
   * navegue a él.
   *
   * ── Por qué una transacción CORTA y propia ───────────────────────────────
   *
   * `nextFolio` toma el lock de la fila `(tenant, serie)` y no lo suelta hasta
   * el COMMIT. Si el folio se pidiera dentro de la transacción del ledger, ese
   * lock quedaría tomado durante TODO el posteo —resolver líneas, bloquear
   * saldos, insertar movimientos— y cualquier otra persona creando un
   * documento de la misma serie esperaría todo eso. Acá la transacción hace
   * dos INSERT y termina: el lock dura milisegundos.
   *
   * Es también lo que permite retomar un movimiento por su folio: el número
   * existe desde el primer momento, no desde que se confirma.
   */
  async createDraft(
    user: AuthUser,
    input: CreateDraftInput,
    scope?: UserScope,
  ): Promise<InventoryDocument> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      if (scope !== undefined) {
        assertWarehouseInScope(scope, input.warehouseId);
      }
      // Un borrador contra un almacén desactivado no se podría confirmar
      // nunca: mejor frenarlo antes de que alguien cargue 80 líneas.
      await assertActiveWarehouse(tx, user.tenantId, input.warehouseId);

      // ── UN SOLO CONTEO ABIERTO POR ALMACÉN ────────────────────────────
      //
      // Un conteo es una FOTO del almacén en un momento. Dos borradores
      // sobre el mismo almacén son dos fotos que se contradicen — y peor:
      // cada línea guarda el teórico que vio al capturarse, así que aprobar
      // el segundo pisaría el ajuste del primero con datos ya viejos.
      //
      // Entradas y salidas sí conviven: dos personas descargando camiones
      // distintos no se estorban (Carlos, 2026-08-30).
      //
      // F10-SEC2-27 (r3-5): revisar y después crear deja una ventana, y dos
      // «Nuevo conteo» a la vez (o un doble toque) abrían dos. Un candado de
      // asesoría por negocio y almacén las forma: la segunda revisa cuando la
      // primera ya hizo commit, ve su borrador y responde el 409. Dura lo que
      // la transacción y no lo toma nada más; no hace falta migración.
      if (input.type === "physical_count") {
        const clave = `inventory-count:${user.tenantId}:${input.warehouseId}`;
        await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${clave}, 0))`;
        const abierto = await tx.inventoryDocument.findFirst({
          where: {
            tenantId: user.tenantId,
            warehouseId: input.warehouseId,
            type: "physical_count",
            status: "draft",
          },
          select: { folio: true },
          orderBy: { createdAt: "asc" },
        });
        if (abierto) {
          // El FOLIO en el mensaje: sin él, "ya hay uno abierto" obliga a
          // buscarlo a mano para saber cuál cancelar.
          throw new ConflictException({
            message: "inventory.count_already_open",
            args: { folio: abierto.folio },
            folio: abierto.folio,
          });
        }
      }

      const folio = await nextFolio(tx, user.tenantId, input.type);

      return tx.inventoryDocument.create({
        data: {
          tenantId: user.tenantId,
          folio,
          type: input.type,
          warehouseId: input.warehouseId,
          createdBy: user.userId,
        },
      });
    });
  }

  /**
   * Sella el documento. Lo llama cada `confirm` DENTRO de su transacción, con
   * los movimientos ya insertados.
   *
   * ── El lock lógico ───────────────────────────────────────────────────────
   *
   * `UPDATE … WHERE id = ? AND status = 'draft'` y exigir que haya afectado
   * una fila. La alternativa —leer el estado y después actualizar— deja una
   * ventana entre las dos consultas: dos personas confirmando el mismo
   * borrador desde dos pantallas leerían `draft` las dos y el saldo se sumaría
   * dos veces. Acá la condición viaja DENTRO del UPDATE, así que Postgres la
   * evalúa sobre la fila ya bloqueada.
   *
   * El trigger de F3-DOC-02 es la red de atrás: si esto fallara, un UPDATE
   * sobre un documento ya confirmado revienta con 42501.
   */
  async markConfirmed(
    tx: Prisma.TransactionClient,
    tenantId: string,
    documentId: string,
    userId: string,
  ): Promise<InventoryDocument> {
    const [confirmed] = await tx.$queryRaw<InventoryDocument[]>`
      UPDATE inventory_documents
      SET status = 'confirmed', confirmed_by = ${userId}::uuid, confirmed_at = now(), updated_at = now()
      WHERE id = ${documentId}::uuid AND tenant_id = ${tenantId}::uuid AND status = 'draft'
      RETURNING id, folio, type, status, confirmed_by AS "confirmedBy", confirmed_at AS "confirmedAt"`;

    if (confirmed === undefined) {
      // O no existe, o alguien lo cerró primero. Las dos son 409 para el
      // usuario: "esto ya no es un borrador", y la pantalla se refresca.
      throw new ConflictException({ message: "inventory.document_not_draft" });
    }

    return confirmed;
  }

  /**
   * Anula un borrador. **El folio se queda con él**: la serie no pierde
   * números y quien audita puede explicar cada uno. Anular un confirmado no
   * existe — eso se corrige registrando otro movimiento.
   */
  async cancel(
    user: AuthUser,
    documentId: string,
    reason?: string,
    scope?: UserScope,
  ): Promise<InventoryDocument> {
    return this.prisma.withTenantContext(user.tenantId, (tx) =>
      this.cancelDraftWithinTx(tx, user.tenantId, user.userId, documentId, reason, scope),
    );
  }

  /**
   * F9-PURCH-03 — anular un borrador DENTRO de una transacción ajena.
   *
   * Existe porque anular una compra tiene que anular, en el MISMO commit, el
   * borrador de entrada que ella abrió: o se caen las dos cosas o no se cae
   * ninguna. `cancel` abre su propio `withTenantContext`, y llamarlo desde
   * otra transacción tomaría una SEGUNDA conexión del pool —dos
   * transacciones, dos commits— justo donde la atomicidad es el punto.
   *
   * Verifica pertenencia Y estado. El update va sin `tenantId` porque
   * `assertDraft` ya probó que el documento es de este tenant, dentro de la
   * misma transacción.
   */
  async cancelDraftWithinTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
    documentId: string,
    reason?: string,
    scope?: UserScope,
  ): Promise<InventoryDocument> {
    await this.assertDraft(tx, tenantId, documentId, scope);

    return tx.inventoryDocument.update({
      where: { id: documentId },
      data: {
        status: "canceled",
        canceledBy: userId,
        canceledAt: new Date(),
        cancelReason: reason ?? null,
      },
    });
  }

  /**
   * Edita la cabecera del borrador: motivo, referencia, nota, autorizador.
   *
   * Es autoguardado, igual que las líneas — cada cambio en el formulario cae
   * acá. Por eso NO valida las reglas del motivo: elegir «Factura» y todavía no
   * haber escrito el número es un estado normal mientras se carga. Lo que
   * valida duro es el confirm.
   */
  async updateHeader(
    user: AuthUser,
    documentId: string,
    dto: UpdateDocumentDto,
    scope?: UserScope,
  ): Promise<InventoryDocument> {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await this.assertDraft(tx, user.tenantId, documentId, scope);

      // En un documento que NACIÓ de un traspaso, DOS campos son derivados y
      // el resto no. El motivo y el otro almacén los fijó `createReceiptDraft`
      // desde el traspaso; cambiarlos deja una recepción que ya no apunta a
      // ningún despacho. El agujero llegaba por la pantalla: el `<select>` de
      // motivo no ofrece "Traspaso", así que quien intentaba corregir lo que
      // veía solo podía elegir otro motivo — y ese patch limpia el
      // `linked_warehouse_id` unas líneas más abajo.
      //
      // Lo que SÍ se edita, y por eso el bloqueo no puede ser de toda la
      // cabecera: la NOTA, que es donde se explica el faltante ("llegaron 8 de
      // 10"). Un primer intento bloqueó el PATCH entero y rompió justo ese
      // caso — lo cazó el e2e de recepción con faltante. Las cantidades van
      // por `DocumentLinesService`, no por acá.
      //
      // F9-PURCH-03: la misma regla vale para un documento que nació de OTRO
      // módulo (`source_module`, hoy una compra): el motivo lo fijó quien lo
      // creó —«Factura de compra»— y cambiarlo deja una entrada que ya no
      // explica de dónde salió su costo. La nota sigue editable por lo mismo
      // de siempre: es donde se anota el faltante.
      const derivado = document.transferId !== null || document.sourceModule !== null;
      if (derivado) {
        const tocaDerivados =
          (dto.reasonCode !== undefined && dto.reasonCode !== document.reasonCode) ||
          (dto.linkedWarehouseId !== undefined &&
            dto.linkedWarehouseId !== document.linkedWarehouseId);
        if (tocaDerivados) {
          throw new ConflictException({
            message:
              document.transferId !== null
                ? "inventory.transfer_header_locked"
                : "inventory.source_header_locked",
          });
        }
      }

      // El destino se valida ACÁ aunque el resto de la cabecera no: un almacén
      // igual al origen o inexistente no es un estado "a medio llenar", es
      // imposible — y la base lo rechaza con un CHECK o una FK, que sin este
      // guard llegan al usuario como un 500 sin explicación.
      if (dto.linkedWarehouseId !== undefined && dto.linkedWarehouseId !== null) {
        if (dto.linkedWarehouseId === document.warehouseId) {
          throw new UnprocessableEntityException({
            message: "inventory.transfer_same_warehouse",
            args: { field: "linkedWarehouseId" },
          });
        }
        await assertActiveWarehouse(tx, user.tenantId, dto.linkedWarehouseId);
      }

      // Se mira el motivo RESULTANTE, no el que venía: un patch que solo trae
      // `reasonCode` deja el resto como estaba.
      const motivoFinal = dto.reasonCode ?? document.reasonCode;
      const dejaDeSerTraspaso = motivoFinal !== "transfer";

      return tx.inventoryDocument.update({
        where: { id: documentId },
        data: {
          ...(dto.reasonCode !== undefined && { reasonCode: dto.reasonCode }),
          ...(dto.reference !== undefined && { reference: dto.reference ?? null }),
          ...(dto.reasonNote !== undefined && { reasonNote: dto.reasonNote ?? null }),
          ...(dto.authorizedBy !== undefined && { authorizedBy: dto.authorizedBy ?? null }),
          // El destino SOLO existe en un traspaso: al salir de ese motivo hay
          // que soltarlo aunque el cliente no lo mande. Su selector desaparece
          // de la pantalla junto con el motivo, así que quedaba pegado e
          // INVISIBLE — y el CHECK de `stock_movements`
          // (`(reason='transfer') = (linked IS NOT NULL)`) reventaba recién en
          // el confirm, como un 500 sin explicación. Es lo que le pasó a la
          // ENT-000002 de producción.
          ...(dejaDeSerTraspaso
            ? { linkedWarehouseId: null }
            : dto.linkedWarehouseId !== undefined && {
                linkedWarehouseId: dto.linkedWarehouseId ?? null,
              }),
        },
      });
    });
  }

  /**
   * El listado de una serie. Los tres menús (Entradas, Salidas, Inventario)
   * son el MISMO componente con distinto `type`, por eso el filtro es
   * obligatorio.
   *
   * La búsqueda por folio es PARCIAL y sin distinguir mayúsculas: se busca por
   * el número que trae el papel en la mano, y quien lo dicta por teléfono dice
   * "cuarenta y dos", no "ENT-000042".
   */
  /**
   * La zona horaria del negocio, para traducir días del calendario a
   * instantes. Una fila por clave primaria: lo más barato que hace Postgres.
   * No se cachea a propósito — un valor viejo daría un rango equivocado justo
   * cuando el tenant cambia de zona, y en silencio.
   */
  private async zonaDelNegocio(tenantId: string): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    return tenant?.timezone ?? "UTC";
  }

  async list(user: AuthUser, query: ListDocumentsQueryDto, scope: UserScope) {
    // Mismo criterio que el kardex: el rango son DÍAS del calendario del
    // negocio. Acá el defecto estaba disfrazado —usaba `T23:59:59.999Z`, fin
    // de día en UTC— así que en `America/Mexico_City` (UTC−6) perdía todo lo
    // capturado después de las 18:00 locales.
    const zona = await this.zonaDelNegocio(user.tenantId);
    // Sin filtro explícito no se muestran los anulados: crear un borrador es
    // barato y va a haber anulados vacíos que no tienen por qué ensuciar la
    // vista de todos los días.
    const statuses: InventoryDocumentStatus[] = query.status
      ? [query.status]
      : ["draft", "confirmed"];
    const rango: Prisma.DateTimeFilter = {
      ...(query.from !== undefined && { gte: startOfDayUtc(query.from, zona) }),
      // `lt` y no `lte`: el fin de día es el ARRANQUE del siguiente, así no
      // se pierde el último milisegundo del día.
      ...(query.to !== undefined && { lt: endOfDayUtc(query.to, zona) }),
    };
    const where: Prisma.InventoryDocumentWhereInput = {
      tenantId: user.tenantId,
      type: query.type,
      status: { in: statuses },
      ...(query.warehouseId !== undefined && { warehouseId: query.warehouseId }),
      ...(query.createdBy !== undefined && { createdBy: query.createdBy }),
      // «Folio o referencia» (Carlos, 2026-12-20): la entrada que nace de una
      // compra guarda en `reference` la factura del proveedor, y quien tiene el
      // papel en la mano busca por ese número. Va dentro de un `AND` porque el
      // rango de fechas de abajo ya ocupa la clave `OR`.
      ...(query.folio !== undefined && {
        AND: [
          {
            OR: [
              { folio: { contains: query.folio, mode: "insensitive" as const } },
              { reference: { contains: query.folio, mode: "insensitive" as const } },
            ],
          },
        ],
      }),
      // La fecha que filtra es la que la pantalla muestra: la del ESTADO del
      // documento (Carlos, 2026-09-02) — apertura en borrador, asiento en
      // confirmado, cancelación en cancelado. Un `OR` por estado y no un
      // COALESCE en SQL crudo: así se conservan el RLS, el alcance y la
      // paginación de Prisma. Es la misma regla que `effectiveDocumentDate`
      // del web, dicha como columna.
      ...(Object.keys(rango).length > 0 && {
        OR: statuses.map((status) => ({ status, [effectiveDocumentDateField(status)]: rango })),
      }),
      // El alcance del usuario: un Manager no ve documentos de un almacén que
      // no administra.
      ...(scope.warehouseIds !== "all" && { warehouseId: { in: scope.warehouseIds } }),
    };

    const campoOrden = query.status ? effectiveDocumentDateField(query.status) : "createdAt";
    // `nulls: "last"` solo cabe en columnas nullable: `created_at` no lo es y
    // Prisma rechaza el objeto ahí.
    const ordenPorFecha: Prisma.InventoryDocumentOrderByWithRelationInput =
      campoOrden === "createdAt"
        ? { createdAt: "desc" }
        : { [campoOrden]: { sort: "desc", nulls: "last" } };

    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const [total, rows] = await Promise.all([
        tx.inventoryDocument.count({ where }),
        tx.inventoryDocument.findMany({
          where,
          // Orden TOTAL, con el folio de desempate. Por la fecha del estado
          // cuando se pide UN estado (es la columna que se ve); la pestaña
          // mixta sigue por la apertura, porque Prisma no ordena por COALESCE
          // y una fila confirmada puede salir «fuera de orden» respecto a la
          // columna: compromiso explícito.
          orderBy: [ordenPorFecha, { folio: "desc" }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: {
            warehouse: { select: { id: true, name: true } },
            creator: { select: { id: true, firstName: true, lastName: true } },
            _count: { select: { lines: true } },
          },
        }),
      ]);

      return {
        rows: rows.map((d) => ({
          id: d.id,
          folio: d.folio,
          type: d.type,
          status: d.status,
          warehouse: d.warehouse,
          reasonCode: d.reasonCode,
          reference: d.reference,
          lineCount: d._count.lines,
          createdAt: d.createdAt,
          createdBy: d.creator,
          confirmedAt: d.confirmedAt,
          canceledAt: d.canceledAt,
        })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  /**
   * **El detalle ES la vista previa.** No hay endpoint aparte: resuelve las
   * líneas del borrador contra el saldo del momento y devuelve qué pasaría,
   * sin escribir nada.
   *
   * Usa la MISMA `resolveLines` que el confirm (en modo `preview`), y esa es
   * toda la garantía de que lo que se ve sea lo que se asienta.
   */
  async detail(user: AuthUser, documentId: string, scope?: UserScope) {
    return this.prisma.withTenantContext(user.tenantId, async (tx) => {
      const document = await tx.inventoryDocument.findFirst({
        where: { id: documentId, tenantId: user.tenantId },
        include: {
          lines: { orderBy: { lineNo: "asc" } },
          warehouse: { select: { id: true, name: true } },
        },
      });
      if (document === null) {
        throw new NotFoundException({ message: "inventory.document_not_found" });
      }
      // F10-SEC2-09 — el de una sucursal fuera del alcance, como si no existiera
      // (el de un traspaso se ve también desde la otra punta).
      assertRecordInScope(scope, documentReadWarehouses(document), "inventory.document_not_found");

      const direction = document.type === "exit" ? "exit" : "entry";
      const esConteo = document.type === "physical_count";
      // Un documento asentado o anulado es HISTORIA. La previa —errores,
      // «disponible», plan FEFO, proyección del saldo contra el de HOY— es
      // cosa de borradores: correrla sobre un confirmado producía «hay 0 y
      // se piden 29» en una salida que acababa de dejar el saldo en 0
      // (Carlos, 2026-09-01). Lo que pasó no se recalcula: se cuenta.
      const esBorrador = document.status === "draft";
      // El costo de una compra es el dato que el costo promedio del inventario
      // va a usar. Que falte se sabía al confirmar, con un aviso suelto arriba
      // que en un documento de cuarenta líneas no señalaba a ninguna (Carlos,
      // 2026-09-08): ahora es un error DE LÍNEA, como el conteo vacío.
      const requiereCosto =
        document.reasonCode !== null && REASON_RULES[document.reasonCode].requiresUnitCost;
      const resolved = await resolveLines(
        tx,
        user.tenantId,
        document.lines.map((l) => ({
          productId: l.productId,
          presentationId: l.presentationId,
          // En un conteo la cantidad vive en `counted`: la línea dice cuánto
          // HAY, no cuánto se mueve. Sin esto, `resolveLines` la marcaba como
          // "cantidad faltante" y ni siquiera llegaba a resolver el lote.
          quantity: esConteo ? l.counted : l.quantity,
          unitCost: l.unitCost,
          lotCode: l.lotCode,
          expiresAt: l.expiresAt,
          location: l.location,
        })),
        {
          direction,
          reasonCode: document.reasonCode ?? "adjustment",
          mode: "preview",
          allowEmptyQuantity: esConteo,
          // La misma regla que el confirm: la previa marca la fila ANTES de
          // que el confirm la rechace (un borrador que esperó a que su
          // caducidad pasara, o el lote heredado que ya caducó).
          rejectPastExpiry: esBorrador && documentRejectsPastExpiry(document),
        },
      );

      // El saldo actual de los productos involucrados, en UNA query.
      const productIds = [...new Set(document.lines.map((l) => l.productId))];
      const [saldos, catalogo, bases] = await Promise.all([
        productIds.length === 0
          ? Promise.resolve([])
          : tx.stockByWarehouse.findMany({
              where: { productId: { in: productIds }, warehouseId: document.warehouseId },
              select: { productId: true, quantity: true },
            }),
        // El catálogo de lo que YA está en el documento: la pantalla necesita
        // la unidad base y el factor para decir "3 Caja = 36 unidad", y el
        // listado de presentaciones para poder cambiarla. Va acá y no en una
        // query por fila: un documento de 80 líneas haría 80 viajes desde el
        // navegador para pintar una frase.
        productIds.length === 0
          ? Promise.resolve([])
          : tx.product.findMany({
              where: { id: { in: productIds }, tenantId: user.tenantId },
              select: {
                id: true,
                sku: true,
                name: true,
                baseUnit: true,
                isComposite: true,
                tracksLots: true,
                // La ubicación de REFERENCIA del catálogo: la pantalla la
                // ofrece como valor inicial de la línea (Carlos, 2026-09-01).
                location: true,
                presentations: {
                  where: { isActive: true },
                  orderBy: { factor: "asc" },
                  select: {
                    id: true,
                    name: true,
                    factor: true,
                    allowFractionalInput: true,
                    isPurchasable: true,
                    isSellable: true,
                  },
                },
              },
            }),
        // F10-BULK — cuál es la presentación BASE de cada producto: solo ahí la
        // cantidad lleva el botón de unidad («Bolsa 1 Kg» también vale 1, y ahí
        // la cantidad son bolsas).
        basePresentationIds(tx, productIds),
      ]);
      // F10-BULK-11: el nombre de cada presentación que nombra un desglose,
      // también de las ya desactivadas (el catálogo de arriba trae solo las activas).
      const nombresDesglose = esConteo
        ? await countBreakdownNames(tx, user.tenantId, document.lines)
        : new Map<string, string>();
      const saldoPorProducto = new Map(
        saldos.map((s) => [s.productId, new Prisma.Decimal(s.quantity.toString())]),
      );

      // El reparto FEFO que se APLICARÍA, solo en salidas. Sale del MISMO
      // `allocateFefo` que usa el confirm: si fueran dos repartos podrían
      // elegir lotes distintos y la previa mentiría justo en el dato por el
      // que existe.
      //
      // Las líneas con lote ELEGIDO también entran (Carlos, 2026-12-23): lo que
      // apartan no lo puede ofrecer una automática, y si su lote no alcanza se
      // avisa aquí. Pero su reparto no se muestra: la persona ya sabe cuál es.
      //
      // Lo sin lote sale PRIMERO (Carlos, 2026-10-31) y la previa lo muestra
      // igual que el confirm lo asienta: como la primera toma, con
      // `lotCode: null`.
      type TomaPrevia = {
        lotCode: string | null;
        expiresAt: Date | null;
        location: string;
        quantity: string;
      };
      const planPorLinea = new Map<number, TomaPrevia[]>();
      // Lo que FEFO no alcanza a cubrir, por línea. El confirm lo rechaza
      // ANTES que el ledger, así que la previa tiene que avisarlo igual: sin
      // esto, decía «todo bien» y el confirm fallaba.
      const faltantePorLinea = new Map<
        number,
        { available: string; requested: string; lotCode?: string | null }
      >();
      // «Un renglón, un lote» (Carlos, 2026-12-23): lo que no cabe en el lote
      // del renglón y a cuál puede pasar, en la presentación del renglón.
      const excedentePorLinea = new Map<number, { quantity: string; nextLotCode: string | null }>();
      let lotesPorProducto = new Map<string, ExitLotOption[]>();
      let sinLotePorProducto = new Map<string, string>();
      if (direction === "exit" && esBorrador) {
        const conLotes = catalogo.filter((p) => p.tracksLots).map((p) => p.id);
        lotesPorProducto = await listExitLots(tx, user.tenantId, document.warehouseId, conLotes);
        sinLotePorProducto = await unlottedThatGoesFirst(
          tx,
          user.tenantId,
          document.warehouseId,
          conLotes,
          document.reasonCode,
        );
        const conCantidad = document.lines
          .map((line, index) => ({ line, index, res: resolved[index] }))
          .filter((item) => item.res !== undefined && item.res.errors?.length === 0);

        const planes = await planLotsFefo(
          tx,
          user.tenantId,
          document.warehouseId,
          conCantidad.map((item) => ({
            lineIndex: item.index,
            productId: item.line.productId,
            quantityBase: item.res?.quantityBase ?? new Prisma.Decimal(0),
            singleLot: true,
            ...(item.res?.lotId !== undefined && {
              lotId: item.res.lotId,
              location: item.res.location,
            }),
          })),
          // El MISMO motivo que usará el confirm. Sin esto, una venta vería en
          // la previa un lote vencido que después el confirm se niega a tomar
          // — y la previa existe justamente para que eso no pase.
          document.reasonCode,
        );
        const planesPorProducto = new Map<string, FefoLinePlan[]>();
        for (const [i, plan] of planes.entries()) {
          const productId = conCantidad[i]?.line.productId ?? "";
          planesPorProducto.set(productId, [...(planesPorProducto.get(productId) ?? []), plan]);
        }
        for (const [i, plan] of planes.entries()) {
          const elegido = conCantidad[i]?.line.lotCode ?? null;
          const tomas: TomaPrevia[] = plan.takes.map((take) => ({
            lotCode: take.lotCode,
            expiresAt: take.expiresAt,
            location: take.location,
            quantity: take.quantity.toString(),
          }));
          if (plan.unlotted.greaterThan(0)) {
            tomas.unshift({
              lotCode: null,
              expiresAt: null,
              location: "",
              quantity: plan.unlotted.toString(),
            });
          }
          if (tomas.length > 0 && elegido === null) {
            planPorLinea.set(plan.lineIndex, tomas);
          }
          if (plan.shortfall.greaterThan(0)) {
            const pedido = conCantidad[i]?.res?.quantityBase ?? new Prisma.Decimal(0);
            const origen = elegido ?? sourceOfPlan(plan);
            faltantePorLinea.set(plan.lineIndex, {
              available: pedido.minus(plan.shortfall).toString(),
              requested: pedido.toString(),
              ...(origen !== undefined && { lotCode: origen }),
            });
            const linea = conCantidad[i]?.line;
            if (linea?.quantity != null && origen !== undefined) {
              const producto = catalogo.find((p) => p.id === linea.productId);
              const captura =
                producto?.presentations.find((p) => p.id === linea.presentationId) ?? BASE_CAPTURE;
              const quedan = lotsLeft(
                lotesPorProducto.get(linea.productId) ?? [],
                sinLotePorProducto.get(linea.productId),
                planesPorProducto.get(linea.productId) ?? [],
              );
              const enOtros = leftElsewhere(quedan, origen);
              const siguiente = nextLotForExcess(quedan, captura, origen, document.reasonCode);
              if (enOtros.greaterThan(0) && plan.shortfall.greaterThan(enOtros)) {
                // Ni con todos los lotes alcanza (Carlos, 2026-12-23): se dice
                // el TOTAL desde aquí, sin ofrecer pasar algo que tampoco cabe.
                faltantePorLinea.set(plan.lineIndex, {
                  available: pedido.minus(plan.shortfall).plus(enOtros).toString(),
                  requested: pedido.toString(),
                });
              } else if (siguiente !== undefined) {
                excedentePorLinea.set(plan.lineIndex, {
                  quantity: splitExcess(linea.quantity, plan.shortfall, captura).move.toString(),
                  nextLotCode: siguiente.lotCode,
                });
              }
            }
          }
        }
      }

      // Un compuesto no tiene saldo propio: se arma al consumirlo. Su techo son
      // las unidades ARMABLES con los componentes DE ESTE ALMACÉN — sumar todos
      // diría que se pueden armar 10 cuando están en otra bodega.
      const unidadesArmables = new Map<string, number>();
      for (const p of catalogo) {
        if (p.isComposite) {
          const { units } = await this.composition.availability(user, p.id, document.warehouseId);
          unidadesArmables.set(p.id, units);
        }
      }

      // ── La RECONCILIACIÓN del conteo físico (F3-COUNT-02) ────────────
      //
      // No hay endpoint aparte: el detalle del borrador ES la reconciliación.
      // Un lugar menos donde el teórico podría calcularse distinto.
      //
      // El teórico de un producto CON lote se lee por (lote, ubicación) y no
      // del total del producto: contar el estante B-2 no dice nada del A-1.
      const teoricoPorLinea = new Map<number, Prisma.Decimal>();
      // El saldo con el que ARRANCA el encadenado de cada producto con lote:
      // la suma de sus cubetas REPRESENTADAS en la planilla. El conteo es
      // absoluto (Carlos, 2026-09-01): lo que no está en la planilla se vacía
      // y el residuo sin lote se cancela, así que partir del saldo del
      // producto mostraría un «antes» que ya no va a existir — y acusaba
      // «no hay suficiente existencia» al contar cero sobre un producto cuyo
      // saldo era menor que la suma de sus lotes.
      const inicioPorProducto = new Map<string, Prisma.Decimal>();
      // Fila repetida (mismo lote y ubicación que otra): línea → primera.
      const repetidaDe = new Map<number, number>();
      // F10-BULK-09: el MISMO producto en dos filas sin lote. Cada una se
      // cuadra contra el teórico completo, así que la segunda no se puede
      // confirmar: se marca ella, no la primera, igual que con los lotes.
      const productoRepetidoDe = new Map<number, number>();
      if (esConteo) {
        const primeraSinLote = new Map<string, number>();
        for (const line of document.lines) {
          if (line.lotCode !== null || line.counted === null) {
            continue;
          }
          const primera = primeraSinLote.get(line.productId);
          if (primera === undefined) {
            primeraSinLote.set(line.productId, line.lineNo);
          } else {
            productoRepetidoDe.set(line.lineNo, primera);
          }
        }
      }
      if (esConteo && document.lines.length > 0) {
        const conLote = document.lines.filter((l) => l.lotCode !== null);
        // La fila SIN lote de un producto que SÍ se controla por lote vale lo
        // que no tiene lote: el saldo menos sus lotes, como en la plantilla y
        // en la importación (Carlos, 2026-11-01, el Queso Oaxaca).
        const sinLoteIds = [
          ...new Set(document.lines.filter((l) => l.lotCode === null).map((l) => l.productId)),
        ];
        const conControlDeLote = new Set(
          sinLoteIds.length === 0
            ? []
            : (
                await tx.product.findMany({
                  where: { tenantId: user.tenantId, id: { in: sinLoteIds }, tracksLots: true },
                  select: { id: true },
                })
              ).map((p) => p.id),
        );
        const cubetas = await loadCountBuckets(
          tx,
          user.tenantId,
          document.warehouseId,
          [...new Set([...conLote.map((l) => l.productId), ...conControlDeLote])],
          false,
        );
        const porLote = new Map<string, Prisma.Decimal>();
        for (const lista of cubetas.values()) {
          for (const cubeta of lista) {
            porLote.set(
              `${cubeta.productId}|${bucketKeyByCode(cubeta.lotCode, cubeta.location)}`,
              cubeta.quantity,
            );
          }
        }

        const representadas = new Map<string, Set<string>>();
        const vistas = new Map<string, number>();
        for (const line of conLote) {
          const clave = bucketKeyByCode(line.lotCode as string, (line.location ?? "").trim());
          const suyas = representadas.get(line.productId) ?? new Set<string>();
          suyas.add(clave);
          representadas.set(line.productId, suyas);
          if (line.counted !== null) {
            const primera = vistas.get(`${line.productId}|${clave}`);
            if (primera !== undefined) {
              repetidaDe.set(line.lineNo, primera);
            } else {
              vistas.set(`${line.productId}|${clave}`, line.lineNo);
            }
          }
        }
        for (const [productId, claves] of representadas) {
          if (!conLote.some((l) => l.productId === productId && l.counted !== null)) {
            continue;
          }
          const lista = (cubetas.get(productId) ?? []).filter((b) =>
            claves.has(bucketKeyByCode(b.lotCode, b.location)),
          );
          inicioPorProducto.set(productId, sumBuckets(lista));
        }

        for (const line of document.lines) {
          const saldo = saldoPorProducto.get(line.productId) ?? new Prisma.Decimal(0);
          const teorico =
            line.lotCode === null
              ? conControlDeLote.has(line.productId)
                ? saldo.minus(sumBuckets(cubetas.get(line.productId) ?? []))
                : saldo
              : (porLote.get(
                  `${line.productId}|${bucketKeyByCode(line.lotCode, (line.location ?? "").trim())}`,
                ) ?? new Prisma.Decimal(0));
          teoricoPorLinea.set(line.lineNo, teorico);
        }
      }

      // ── El saldo REAL alrededor del asiento (solo confirmados) ────────
      //
      // No se proyecta contra el saldo de HOY (ya movido por este documento y
      // por todo lo posterior): se reconstruye de los movimientos, con la
      // misma suma acumulada del kardex. Por producto: el saldo tras el
      // último movimiento del documento, menos lo que el documento movió, es
      // el saldo con el que ARRANCÓ el asiento.
      //
      // Un conteo asentado y los compuestos (que mueven componentes, no a sí
      // mismos) no tienen esta cadena por línea: su fila queda sin saldo y la
      // pantalla muestra «—», que es mejor que un número reconstruido a
      // medias. El saldo por movimiento, exacto, vive en el kardex.
      const historiaPorProducto = new Map<string, Prisma.Decimal>();
      if (document.status === "confirmed" && !esConteo) {
        const historia = await tx.$queryRaw<{ product_id: string; before_real: string }[]>`
          WITH del_doc AS (
            SELECT product_id,
                   MAX(seq) AS last_seq,
                   SUM(CASE WHEN direction = 'entry' THEN quantity ELSE -quantity END) AS delta_doc
              FROM stock_movements
             WHERE tenant_id = ${user.tenantId}::uuid
               AND document_id = ${documentId}::uuid
             GROUP BY product_id
          )
          SELECT d.product_id,
                 ((SELECT COALESCE(SUM(CASE WHEN m.direction = 'entry' THEN m.quantity ELSE -m.quantity END), 0)
                     FROM stock_movements m
                    WHERE m.tenant_id = ${user.tenantId}::uuid
                      AND m.product_id = d.product_id
                      AND m.warehouse_id = ${document.warehouseId}::uuid
                      AND m.seq <= d.last_seq) - d.delta_doc)::text AS before_real
            FROM del_doc d`;
        for (const fila of historia) {
          historiaPorProducto.set(fila.product_id, new Prisma.Decimal(fila.before_real));
        }
      }

      const signo = direction === "entry" ? 1 : -1;
      // Acumulado por producto: dos líneas del mismo producto tienen que
      // mostrar el efecto ENCADENADO, no las dos partiendo del mismo saldo.
      const acumulado = new Map<string, Prisma.Decimal>();

      const rows = document.lines.map((line, index) => {
        const res = resolved[index];
        // En borrador, la base es el saldo ACTUAL (es una previa); en un
        // asentado, el saldo real del momento del asiento — y si no lo hay
        // (anulado, conteo, compuesto), `null`: la pantalla dirá «—».
        const base = esBorrador
          ? (inicioPorProducto.get(line.productId) ??
            saldoPorProducto.get(line.productId) ??
            new Prisma.Decimal(0))
          : (historiaPorProducto.get(line.productId) ?? null);
        const antes = acumulado.get(line.productId) ?? base;

        // ── Un conteo REEMPLAZA, no suma ──────────────────────────────────
        //
        // La entrada y la salida mueven el saldo por su cantidad; el conteo
        // dice cuánto HAY, así que su efecto es `saldo − teórico + contado`.
        // Con la fórmula de entrada, contar 40 sobre un teórico de 40 mostraba
        // que el saldo pasaría de 40 a 80 — y esta es la pantalla donde se
        // decide si confirmar un ajuste de inventario, así que una columna
        // que dice "va a subir" cuando en realidad "se queda igual" es peor
        // que no mostrar nada (Carlos, 2026-08-30).
        //
        // Las líneas SIN contar no mueven nada: quien contaba no llegó a esa
        // fila, y omitir no es contar cero.
        //
        // Una ASIGNACIÓN DE LOTE tampoco suma: etiqueta piezas que ya estaban
        // (salen del saldo sin lote y entran al lote), así que el total del
        // producto queda igual. Con la fórmula de entrada, asignar 30 y 20 a
        // un saldo de 50 mostraba que subía a 80 y a 100.
        const delta = esConteo
          ? line.counted === null
            ? new Prisma.Decimal(0)
            : new Prisma.Decimal(line.counted.toString()).minus(
                teoricoPorLinea.get(line.lineNo) ?? new Prisma.Decimal(0),
              )
          : document.reasonCode === "lot_assignment"
            ? new Prisma.Decimal(0)
            : (res?.quantityBase ?? new Prisma.Decimal(0)).mul(signo);
        const despues = antes === null ? null : antes.plus(delta);
        if (despues !== null) {
          acumulado.set(line.productId, despues);
        }

        // Una línea de conteo SIN contar está omitida, no mal: quien contaba
        // no llegó a esa fila. Marcarla en rojo sería acusarlo de un error que
        // no cometió. Y en un documento que ya no es borrador no hay NADA que
        // corregir: los errores son de la previa, y la previa ya pasó.
        const omitida = esConteo && line.counted === null;
        const errors = !esBorrador ? [] : [...(res?.errors ?? [])];
        // Cada fila trae su contado (Carlos, 2026-09-01, noche): una vacía o
        // negativa no deja asentar, y se dice en la fila. El cero sí vale.
        if (esBorrador && omitida) {
          errors.push({
            field: "counted",
            code: "inventory.count_required",
            args: { lineNo: line.lineNo },
          });
        } else if (esBorrador && esConteo && line.counted !== null && line.counted.lessThan(0)) {
          errors.push({
            field: "counted",
            code: "inventory.count_negative",
            args: { lineNo: line.lineNo },
          });
        }
        if (esBorrador && requiereCosto && line.unitCost === null) {
          errors.push({
            field: "unitCost",
            code: "inventory.unit_cost_required",
            args: { lineNo: line.lineNo },
          });
        }
        const repite = repetidaDe.get(line.lineNo);
        if (esBorrador && repite !== undefined) {
          errors.push({
            field: "lotCode",
            code: "inventory.count_duplicate_row",
            args: { lineNo: repite },
          });
        }
        const repiteProducto = productoRepetidoDe.get(line.lineNo);
        // Si a la fila le falta el lote, ese es su arreglo: el aviso del
        // renglón repetido sugeriría otro (lo encontró el verificador).
        const faltaLote = errors.some((e) => e.code === "inventory.lot_required");
        if (esBorrador && repiteProducto !== undefined && !faltaLote) {
          errors.push({
            field: "counted",
            code: "inventory.count_duplicate_product",
            args: {
              lineNo: repiteProducto,
              product: catalogo.find((p) => p.id === line.productId)?.name ?? res?.sku ?? "",
            },
          });
        }
        // La previa de una SALIDA avisa antes de confirmar; el rechazo duro lo
        // hace el ledger, con la fila ya bloqueada.
        //
        // Primero lo que FEFO no cubre: en el confirm, FEFO rechaza antes que
        // el ledger, así que el disponible que la previa enseña es el mismo
        // que el confirm va a decir.
        const faltante = faltantePorLinea.get(index);
        if (esBorrador && direction === "exit" && faltante !== undefined && errors.length === 0) {
          const { lotCode, ...cantidades } = faltante;
          errors.push({
            field: "quantity",
            code:
              lotCode === undefined
                ? "inventory.insufficient_stock"
                : lotCode === null
                  ? "inventory.insufficient_unlotted_stock"
                  : "inventory.insufficient_lot_stock",
            args: { sku: res?.sku ?? "", ...cantidades, ...(lotCode != null && { lotCode }) },
          });
        }
        if (
          esBorrador &&
          direction === "exit" &&
          despues !== null &&
          despues.lessThan(0) &&
          errors.length === 0
        ) {
          errors.push({
            field: "quantity",
            code: "inventory.insufficient_stock",
            // El SKU va SIEMPRE: el mensaje lo pide («no hay suficiente de
            // «{sku}»») y sin él la pantalla mostraba el marcador crudo. Un
            // error que no dice de QUÉ producto habla es inútil justo cuando
            // más se necesita: en un documento de cuarenta líneas.
            args: {
              sku: res?.sku ?? "",
              available: antes?.toString() ?? "0",
              requested: delta.abs().toString(),
            },
          });
        }

        return {
          // El id ES lo que el PATCH/DELETE de la línea piden en la URL. Sin
          // exponerlo, el front no tenía con qué llamarlos y mandaba el
          // `lineNo`, que la ruta interpreta como uuid → 500 en cada
          // autoguardado. Lo destapó el e2e de la recepción.
          id: line.id,
          lineNo: line.lineNo,
          productId: line.productId,
          sku: res?.sku ?? "",
          presentationId: line.presentationId,
          quantityInput: line.quantity?.toString() ?? null,
          quantityBase: res?.quantityBase.toString() ?? null,
          unitCost: line.unitCost?.toString() ?? null,
          /** F9-COSTMODE-06: el neto materializado (puente o confirm); `null` en un borrador manual. */
          unitCostNet: line.unitCostNet?.toString() ?? null,
          lotCode: line.lotCode,
          expiresAt: line.expiresAt,
          location: line.location,
          newLot: esBorrador ? (res?.newLot ?? false) : false,
          // «Disponible» y el plan FEFO son preguntas de borrador; sobre un
          // asentado, la respuesta honesta es que ya no aplican.
          available: esBorrador ? (antes?.toString() ?? "0") : null,
          stockBefore: antes?.toString() ?? null,
          stockAfter: despues?.toString() ?? null,
          lotPlan: esBorrador ? (planPorLinea.get(index) ?? null) : null,
          // Solo en el borrador de una salida: es la pregunta de esa pantalla.
          ...(direction === "exit" &&
            esBorrador && { excess: excedentePorLinea.get(index) ?? null }),
          ...(esConteo
            ? {
                theoretical: (teoricoPorLinea.get(line.lineNo) ?? new Prisma.Decimal(0)).toString(),
                counted: line.counted?.toString() ?? null,
                // F10-BULK-11: cómo se contó («2 × Bolsa 1 Kg + 600 g»); `null` sin desglose.
                countBreakdown: describeCountBreakdown(line.countBreakdown, nombresDesglose),
                difference:
                  line.counted === null
                    ? null
                    : new Prisma.Decimal(line.counted.toString())
                        .minus(teoricoPorLinea.get(line.lineNo) ?? new Prisma.Decimal(0))
                        .toString(),
              }
            : {}),
          errors,
        };
      });

      return {
        ...document,
        // F9-PURCH-03: de dónde nació, como par explícito para la pantalla
        // (el módulo lo pinta; el inventario no sabe qué significa).
        source:
          document.sourceModule === null || document.sourceRef === null
            ? null
            : { module: document.sourceModule, ref: document.sourceRef },
        rows,
        products: catalogo.map((p) => ({
          ...p,
          availableUnits: unidadesArmables.get(p.id) ?? null,
          // Los lotes para ELEGIR, solo donde se elige: el borrador de una
          // salida (Carlos, 2026-12-23). El primero es el que saldría solo.
          ...(document.type === "exit" &&
            esBorrador &&
            p.tracksLots && { lots: lotesPorProducto.get(p.id) ?? [] }),
          ...(sinLotePorProducto.has(p.id) && { unlotted: sinLotePorProducto.get(p.id) }),
          // `factor` sale como string decimal, igual que toda cantidad del
          // API: mandarlo como number lo redondearía en el JSON.
          presentations: p.presentations.map((pr) => ({
            ...pr,
            factor: pr.factor.toString(),
            isBase: bases.has(pr.id),
          })),
        })),
        ...(esConteo
          ? {
              countSummary: {
                // `counted` son las filas que alguien SÍ contó. Una fila vacía
                // es "no llegué a esa", que es distinto de contar cero.
                counted: rows.filter((r) => r.counted !== null && r.counted !== undefined).length,
                matches: rows.filter((r) => r.difference === "0").length,
                discrepancies: rows.filter(
                  (r) =>
                    r.difference !== null && r.difference !== undefined && r.difference !== "0",
                ).length,
                skipped: rows.filter((r) => r.counted === null || r.counted === undefined).length,
                newLots: rows.filter((r) => r.newLot).length,
              },
            }
          : {}),
        summary: {
          lines: rows.length,
          products: productIds.length,
          newLots: rows.filter((r) => r.newLot).length,
          errors: rows.filter((r) => r.errors.length > 0).length,
        },
      };
    });
  }

  /**
   * Guarda para todo lo que solo se puede hacer sobre un borrador (agregar
   * líneas, importar un Excel, editar la cabecera, anular, confirmar).
   * Devuelve el documento para que el llamador no lo relea.
   *
   * ── Bloquea la fila hasta el commit (F10-SEC2-27, r3-3) ─────────────────
   *
   * Solo la usan caminos que ESCRIBEN, y todos la llaman primero. Sin el
   * candado, un renglón o la cabecera guardados mientras otro confirma
   * pasaban (el trigger de los renglones lee el estado sin bloquear y veía
   * `draft`) y quedaban en el documento confirmado sin asentarse. Con él, el
   * confirm espera a la edición en curso, y la edición que llega durante un
   * confirm espera y después responde «no es borrador». Orden de candados:
   * el documento es lo PRIMERO que toma el confirm, y después vienen el
   * traspaso y los saldos como siempre; quien anula una compra toma la compra
   * antes que su entrada. Nadie toma el documento después de un saldo.
   */
  async assertDraft(
    tx: Prisma.TransactionClient,
    tenantId: string,
    documentId: string,
    scope?: UserScope,
  ): Promise<InventoryDocument> {
    // `tenantId` en el WHERE **además** de la RLS, que es el molde del resto de
    // los services (ver `warehouses.service.ts`). No es redundancia: la RLS de
    // estas tablas llega recién en F3-DB-04, y un test de este archivo probó
    // que sin este filtro un usuario de otro tenant podía anular el documento
    // ajeno. Aunque estuviera puesta, apoyarse en UNA sola barrera para el
    // aislamiento es exactamente lo que no queremos.
    await tx.$queryRaw`
      SELECT id FROM inventory_documents
       WHERE id = ${documentId}::uuid AND tenant_id = ${tenantId}::uuid
         FOR UPDATE`;
    // Leído DESPUÉS del candado: en READ COMMITTED cada consulta ve lo último
    // confirmado, así que aquí ya se ve lo que dejó quien lo tenía.
    const document = await tx.inventoryDocument.findFirst({
      where: { id: documentId, tenantId },
    });

    if (document === null) {
      throw new NotFoundException({ message: "inventory.document_not_found" });
    }
    // F10-SEC2-09 — fuera del alcance responde igual que si no existiera, y
    // ANTES del estado: un 409 «no es borrador» confirmaría que existe. Sin
    // `scope` (otro servicio, como la compra) no se revisa.
    assertRecordInScope(scope, document.warehouseId, "inventory.document_not_found");
    if (document.status !== "draft") {
      throw new ConflictException({ message: "inventory.document_not_draft" });
    }

    return document;
  }
}
