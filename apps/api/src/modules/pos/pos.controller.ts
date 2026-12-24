import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { PriceSnapshotResponse } from "@sellpoint/shared";
import type { Request, Response } from "express";
import { I18nService } from "nestjs-i18n";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { AllowedInFreeTier } from "../billing/decorators/allowed-in-free-tier.decorator";
import { RequiresFeature } from "../billing/decorators/requires-feature.decorator";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import { ShiftPdfService } from "../reports/shift-pdf.service";
import { type WarehouseSummary, WarehousesService } from "../warehouses/warehouses.service";
import {
  type CashMovementList,
  type CashMovementRow,
  CashMovementsService,
} from "./cash-movements.service";
import { CashboxService, type SessionArqueo } from "./cashbox.service";
import {
  type CancelCashMovementDto,
  type CreateCashMovementDto,
  cancelCashMovementSchema,
  createCashMovementSchema,
} from "./dto/cash-movement.dto";
import {
  type CreateSaleDto,
  createSaleSchema,
  saleIdempotencyKeySchema,
} from "./dto/create-sale.dto";
import {
  type CancelSaleDto,
  cancelSaleSchema,
  type ListSalesQuery,
  listSalesQuerySchema,
} from "./dto/list-sales.dto";
import {
  type LookupQuery,
  lookupQuerySchema,
  type ModelVariantsQuery,
  modelVariantsQuerySchema,
} from "./dto/lookup.dto";
import {
  type CloseSessionDto,
  closeSessionSchema,
  type OpenSessionDto,
  openSessionSchema,
} from "./dto/open-session.dto";
import { type PriceSnapshotQuery, priceSnapshotQuerySchema } from "./dto/price-snapshot.dto";
import {
  type CancelQuoteDto,
  type CreateQuoteDto,
  cancelQuoteSchema,
  createQuoteSchema,
  type ListQuotesQuery,
  listQuotesQuerySchema,
} from "./dto/quote.dto";
import { LookupService } from "./lookup.service";
import { PriceSnapshotService } from "./price-snapshot.service";
import { QuotesService } from "./quotes.service";
import { SalesService } from "./sales.service";
import type { TicketWidth } from "./ticket.renderer";
import { TicketService } from "./ticket.service";

/** La IP y el navegador de la petición, para la bitácora (como en Gastos). */
function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F4-CASHBOX-01 — el turno de caja.
 *
 * `pos:sell` en los dos endpoints: consultar el turno es parte de vender. La
 * COTIZACIÓN, en cambio, no pasa por acá — `pos:quote` no exige turno porque
 * cotizar no toca dinero ni stock (decisión de Carlos, 2026-08-20).
 */
@ApiTags("pos")
@Controller("pos")
export class PosController {
  constructor(
    private readonly cashbox: CashboxService,
    private readonly sales: SalesService,
    private readonly lookup: LookupService,
    private readonly quotes: QuotesService,
    private readonly tickets: TicketService,
    private readonly i18n: I18nService,
    private readonly warehouses: WarehousesService,
    private readonly shiftPdf: ShiftPdfService,
    private readonly cashMovements: CashMovementsService,
    private readonly priceSnapshots: PriceSnapshotService,
  ) {}

  /**
   * El ancho del papel. 58 mm es la térmica de mostrador; 80 mm la de
   * mesa. Cualquier otra cosa cae a 58 en vez de reventar: un ticket angosto
   * se lee, un 500 en la caja no.
   */
  private static ancho(value: string | undefined): TicketWidth {
    return value === "80mm" ? "80mm" : "58mm";
  }

  /**
   * Devuelve `{ session: null }` y NO un 404 cuando no hay turno: "todavía no
   * abriste" es una respuesta legítima a la pregunta, no un error. La pantalla
   * la usa para decidir si muestra el carrito o la apertura.
   */
  @Get("session")
  @RequirePermissions("pos:sell")
  async current(@CurrentUser() user: AuthUser) {
    return { session: await this.cashbox.current(user) };
  }

  @AllowedInFreeTier()
  @Post("session")
  @RequirePermissions("pos:sell")
  open(
    @Body(new ZodValidationPipe(openSessionSchema, "pos.invalid_body"))
    dto: OpenSessionDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    return this.cashbox.open(user, scope, dto);
  }

  /**
   * F10-MANFIX-08 — las sucursales donde se puede abrir turno: las ACTIVAS
   * dentro del alcance del usuario, lo mismo que `GET /warehouses?scoped=true`.
   *
   * Con `pos:sell` y no con `warehouses:read`: el rol de fábrica Seller no
   * tiene ese permiso —y no debe tenerlo: le abriría la administración de
   * sucursales en el menú—, así que «Abrir turno» le decía «No hay sucursales
   * disponibles» cada mañana. La caja trae su propia lista.
   */
  @Get("warehouses")
  @RequirePermissions("pos:sell")
  listWarehouses(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<WarehouseSummary[]> {
    return this.warehouses.listScoped(user, scope);
  }

  /**
   * Los totales del turno abierto, para que la pantalla de cierre muestre
   * contra qué se está contando ANTES de escribir el arqueo.
   */
  @Get("session/totals")
  @RequirePermissions("pos:sell")
  async totals(@CurrentUser() user: AuthUser): Promise<SessionArqueo> {
    const sesion = await this.cashbox.current(user);
    // F9-EXP-09: además de lo vendido por método, los gastos en efectivo del
    // cajón y el efectivo ESPERADO (aditivo: `totals` sigue siendo ventas).
    // F10-MANFIX-10: y el fondo inicial, que el esperado ya trae sumado.
    // F10-CASHMOV-03: y las entradas y los retiros de efectivo, al final.
    return sesion === null
      ? ({
          totals: [],
          cashExpenses: { total: "0", count: 0, items: [] },
          openingCash: "0",
          expectedCash: "0",
          cashIn: "0",
          cashOut: "0",
          tips: [],
        } satisfies SessionArqueo)
      : this.cashbox.totals(user, sesion);
  }

  /** Cierra el turno con su arqueo. La diferencia se registra, no bloquea. */
  @AllowedInFreeTier()
  @Post("session/close")
  @HttpCode(200)
  @RequirePermissions("pos:sell")
  closeSession(
    @Body(new ZodValidationPipe(closeSessionSchema, "pos.invalid_body"))
    dto: CloseSessionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.cashbox.close(user, dto);
  }

  /**
   * F10-CASHMOV-02 — las entradas y los retiros de efectivo del turno abierto
   * propio, del más nuevo al más viejo. Sin turno, `{ movements: [] }`: como
   * `GET /pos/session`, «todavía no abriste» no es un error.
   */
  @Get("session/movements")
  @AllowedInFreeTier()
  @RequirePermissions("pos:sell")
  listCashMovements(@CurrentUser() user: AuthUser): Promise<CashMovementList> {
    return this.cashMovements.list(user);
  }

  /**
   * F10-CASHMOV-02 — registra una entrada o un retiro en el turno abierto
   * propio. Con `pos:sell` y sin candado de plan, como abrir y cerrar: el turno
   * existe en todos los planes. Un retiro pide el código del negocio si lo
   * tiene; las reglas viven en `CashMovementsService`.
   */
  @AllowedInFreeTier()
  @Post("session/movements")
  @RequirePermissions("pos:sell")
  createCashMovement(
    @Body(new ZodValidationPipe(createCashMovementSchema, "pos.invalid_body"))
    dto: CreateCashMovementDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashMovementRow> {
    return this.cashMovements.create(user, dto, metaFrom(request));
  }

  /** F10-CASHMOV-02 — anula un movimiento del turno abierto propio. Nunca se borra. */
  @AllowedInFreeTier()
  @Post("session/movements/:id/cancel")
  @HttpCode(200)
  @RequirePermissions("pos:sell")
  cancelCashMovement(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(cancelCashMovementSchema, "pos.invalid_body"))
    dto: CancelCashMovementDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashMovementRow> {
    return this.cashMovements.cancel(user, id, dto, metaFrom(request));
  }

  /**
   * El PDF carta del cierre (Carlos, 2026-11-16), el que la pantalla baja al
   * cerrar. `pos:sell` y solo el turno que la persona abrió: un cajero sin
   * `reports:read` se lleva el suyo, no los de los demás.
   */
  @Get("session/:id/pdf")
  @RequirePermissions("pos:sell")
  async sessionPdf(
    @CurrentUser() user: AuthUser,
    @UuidParam("id") id: string,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const locale = getLocale(request);
    const file = await this.shiftPdf.buildOwn(user, id, locale, (key) =>
      this.i18n.translate(key, { lang: locale }),
    );
    response
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /**
   * F4-CART-01 — el buscador del carrito.
   *
   * `pos:sell` y turno abierto: lo que devuelve es "qué puedo vender AHORA
   * desde acá", una pregunta que sin turno no tiene sujeto. El 409 es el mismo
   * que el del cobro a propósito — la pantalla ya sabe qué hacer con él.
   */
  @Get("lookup")
  @RequirePermissions("pos:sell")
  search(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @Query(new ZodValidationPipe(lookupQuerySchema, "pos.invalid_query"))
    query: LookupQuery,
  ) {
    return this.lookup.searchForPos(user, scope, query);
  }

  /**
   * F10-OFFLINE-01 — la copia del catálogo que el equipo guarda para consultar
   * precios y ubicación sin conexión. Mismo permiso que el buscador de la caja
   * y en todos los planes (Carlos, 2026-12-24).
   *
   * `no-store`: el único que la guarda es el web, en un lugar que borra al
   * cerrar sesión. La caché del navegador no sabe de sesiones.
   */
  @Get("price-snapshot")
  @RequirePermissions("pos:sell")
  @Header("Cache-Control", "no-store")
  priceSnapshot(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(priceSnapshotQuerySchema, "pos.invalid_query"))
    query: PriceSnapshotQuery,
  ): Promise<PriceSnapshotResponse> {
    return this.priceSnapshots.snapshot(user.tenantId, query.since);
  }

  /**
   * F10-VARIANT-12 — en caja, elegir la talla y el color de un modelo.
   *
   * Las variantes del modelo que se pueden vender desde el almacén del turno,
   * como productos listos para el carrito: la tabla de tallas y colores de la
   * caja pinta como agotada la que no llega. Mismo permiso y mismas reglas
   * que la búsqueda; sin el módulo `variants`, 402 como todo lo del modelo.
   * Escanear la etiqueta de una variante no pasa por aquí: es `lookup`.
   */
  @Get("lookup/models/:id")
  @RequirePermissions("pos:sell")
  @RequiresModule("variants")
  modelVariants(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(modelVariantsQuerySchema, "pos.invalid_query"))
    query: ModelVariantsQuery,
  ) {
    return this.lookup.modelVariantsForPos(user, scope, id, query);
  }

  /**
   * El cobro. Exige turno abierto — sin él no hay almacén del que descontar, y
   * una venta suelta sería dinero que nadie cuadra al cerrar el día.
   */
  @AllowedInFreeTier()
  @Post("sales")
  @RequirePermissions("pos:sell")
  createSale(
    @Body(new ZodValidationPipe(createSaleSchema, "pos.invalid_body"))
    dto: CreateSaleDto,
    @CurrentUser() user: AuthUser,
    // La genera el CLIENTE y vive con el carrito hasta que el cobro tiene
    // respuesta (F10-SEC2-14). Es OPCIONAL: sin ella el comportamiento es el
    // de siempre, y con ella un doble tap o un reintento tras perder la señal
    // devuelve la MISMA venta en vez de cobrar dos veces.
    @Headers("idempotency-key") idempotencyKey?: string,
  ) {
    const llave = idempotencyKey?.trim() || undefined;
    if (llave !== undefined && !saleIdempotencyKeySchema.safeParse(llave).success) {
      throw new BadRequestException({ message: "pos.idempotency_key_invalid" });
    }
    return this.sales.create(user, dto, llave);
  }

  /**
   * F4-TICKET-01 — el ticket de la venta.
   *
   * `pos:view` saca el de cualquier venta: **reimprimir es leer**, y quien
   * audita tiene que poder sacar el papel sin poder vender. `pos:sell` saca el
   * de SUS ventas (Carlos, 2026-10-31). Como el guard solo sabe exigir todos
   * los permisos, la regla la aplica `assertCanPrintSaleTicket` en el servicio.
   *
   * Binario y no base64 en JSON, igual que el PDF de F3: el front lo baja con
   * axios `responseType: 'blob'` porque un `<a href>` plano iría sin el Bearer.
   */
  @Get("sales/:id/ticket")
  async saleTicket(
    @CurrentUser() user: AuthUser,
    @UuidParam("id") id: string,
    @Query("width") width: string | undefined,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const locale = getLocale(request);
    const file = await this.tickets.saleTicket(user, id, PosController.ancho(width), (key) =>
      this.i18n.translate(key, { lang: locale }),
    );
    response
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /** El papel con el que el cliente vuelve. `pos:quote`. */
  @Get("quotes/:id/ticket")
  @RequirePermissions("pos:quote")
  async quoteTicket(
    @CurrentUser() user: AuthUser,
    @UuidParam("id") id: string,
    @Query("width") width: string | undefined,
    @Req() request: RequestWithLocale,
    @Res() response: Response,
  ) {
    const locale = getLocale(request);
    const file = await this.tickets.quoteTicket(user, id, PosController.ancho(width), (key) =>
      this.i18n.translate(key, { lang: locale }),
    );
    response
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .send(file.body);
  }

  /**
   * El historial. `pos:view` y no `pos:sell`: un auditor lee las ventas sin
   * poder hacer ninguna.
   */
  @Get("sales")
  @RequirePermissions("pos:view")
  listSales(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listSalesQuerySchema, "pos.invalid_query"))
    query: ListSalesQuery,
  ) {
    return this.sales.list(user, query);
  }

  @Get("sales/:id")
  @RequirePermissions("pos:view")
  saleDetail(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.sales.detail(user, id);
  }

  // ── Cotización (F4-QUOTE) ────────────────────────────────────────────
  //
  // `pos:quote` y SIN turno: cotizar es responder "¿cuánto me sale?", y eso
  // pasa en el mostrador, por teléfono o caminando por el pasillo. Exigir caja
  // abierta para contestar una pregunta sería burocracia pura.

  @RequiresFeature("quotes")
  @Post("quotes")
  @RequirePermissions("pos:quote")
  createQuote(
    @Body(new ZodValidationPipe(createQuoteSchema, "pos.invalid_body"))
    dto: CreateQuoteDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    return this.quotes.create(user, scope, dto);
  }

  @Get("quotes")
  @RequirePermissions("pos:quote")
  listQuotes(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listQuotesQuerySchema, "pos.invalid_query"))
    query: ListQuotesQuery,
  ) {
    return this.quotes.list(user, query);
  }

  /**
   * F10-MANFIX-08 — las sucursales donde se puede cotizar: la MISMA lista que
   * la de la caja (`GET /pos/warehouses`), con `pos:quote`. Es un endpoint
   * hermano y no un «cualquiera de» en el guard porque una recepción puede
   * cotizar sin cobrar: con la lista de la caja, su armador seguiría diciendo
   * que no hay sucursales.
   *
   * Va ANTES de `quotes/:id`, por lo mismo que `quotes/folio/...`: `:id`
   * capturaría el literal `warehouses`.
   */
  @Get("quotes/warehouses")
  @RequirePermissions("pos:quote")
  listQuoteWarehouses(
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ): Promise<WarehouseSummary[]> {
    return this.warehouses.listScoped(user, scope);
  }

  /**
   * F4-QUOTE-02 — la cotización lista para cobrar.
   *
   * `pos:sell` y no `pos:quote`: acá ya no se cotiza, se prepara un cobro. Y
   * exige turno, porque la disponibilidad se resuelve contra el almacén de
   * ESE turno — que puede no ser el de la cotización.
   *
   * Va ANTES de `quotes/:id` a propósito: Nest resuelve por orden de
   * declaración, y `:id` capturaría el literal `folio` como si fuera un uuid.
   */
  @Get("quotes/folio/:folio/for-sale")
  @RequirePermissions("pos:sell")
  quoteForSale(@Param("folio") folio: string, @CurrentUser() user: AuthUser) {
    return this.quotes.forSale(user, folio);
  }

  @Get("quotes/:id")
  @RequirePermissions("pos:quote")
  quoteDetail(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.quotes.detail(user, id);
  }

  @RequiresFeature("quotes")
  @Post("quotes/:id/cancel")
  @HttpCode(200)
  @RequirePermissions("pos:quote")
  cancelQuote(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(cancelQuoteSchema, "pos.invalid_body"))
    dto: CancelQuoteDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    return this.quotes.cancel(user, id, dto, scope);
  }

  /**
   * Anular. `pos:cancel` — que NO está en `POS_SELLER_CODES`: deshacer una
   * operación asentada es decisión de gestión, no de mostrador.
   */
  @AllowedInFreeTier()
  @Post("sales/:id/cancel")
  @HttpCode(200)
  @RequirePermissions("pos:cancel")
  cancelSale(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(cancelSaleSchema, "pos.invalid_body"))
    dto: CancelSaleDto,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    return this.sales.cancel(user, id, dto, scope);
  }
}
