import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { getLocale, type RequestWithLocale } from "../../i18n/request-locale";
import { CurrentUserScope } from "../../infrastructure/warehouse-scope/current-user-scope.decorator";
import type { UserScope } from "../../infrastructure/warehouse-scope/request-warehouse-scope";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresFeature } from "../billing/decorators/requires-feature.decorator";
import { BarcodeCatalogService } from "./barcode-catalog.service";
import { BaseUnitCorrectionService } from "./base-unit-correction.service";
import { CompositionService } from "./composition.service";
import { DeactivateProductsService } from "./deactivate-products.service";
import { type BarcodeLookupQuery, barcodeLookupQuerySchema } from "./dto/barcode-lookup.dto";
import {
  type BaseUnitCorrectionDto,
  baseUnitCorrectionSchema,
} from "./dto/base-unit-correction.dto";
import {
  type DeactivateProductsDto,
  deactivateProductsSchema,
} from "./dto/deactivate-products.dto";
import { type ImportProductsDto, importProductsSchema } from "./dto/import-products.dto";
import { type QuickAddDto, quickAddSchema } from "./dto/quick-add.dto";
import {
  type ReplaceCompositionDto,
  replaceCompositionSchema,
} from "./dto/replace-composition.dto";
import {
  type CreatePresentationDto,
  createPresentationSchema,
  type UpdatePresentationDto,
  updatePresentationSchema,
} from "./dto/upsert-presentation.dto";
import {
  type CreateProductDto,
  createProductSchema,
  type ListProductsQuery,
  listProductsQuerySchema,
  type UpdateProductDto,
  updateProductSchema,
} from "./dto/upsert-product.dto";
import { ImportService } from "./import.service";
import { PresentationsService } from "./presentations.service";
import { ProductsService } from "./products.service";
import { QuickAddService } from "./quick-add.service";

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F2-PROD / F2-PRESENT / F2-BOM. Leer es `products:read` (lo tiene hasta
 * Seller, que necesita ver el catálogo para vender); escribir cualquier
 * cosa —producto, presentación o composición— es `products:manage`.
 */
@ApiTags("products")
@Controller("products")
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly presentationsService: PresentationsService,
    private readonly compositionService: CompositionService,
    private readonly importService: ImportService,
    private readonly barcodeCatalogService: BarcodeCatalogService,
    private readonly quickAddService: QuickAddService,
    private readonly baseUnitCorrectionService: BaseUnitCorrectionService,
    private readonly deactivateProductsService: DeactivateProductsService,
  ) {}

  /**
   * F2-IMPORT-01. `?format=xlsx` devuelve la planilla de Excel; por omisión,
   * CSV con BOM (Excel lo abre nativo y respeta los acentos). Las columnas
   * salen de los campos vigentes del catálogo y las filas, de los productos ya
   * dados de alta: descargar, editar y volver a subir es el camino principal.
   */
  @Get("import/template")
  @RequirePermissions("products:manage")
  async template(
    @Query("format") rawFormat: string | undefined,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const format = rawFormat === "xlsx" ? "xlsx" : "csv";
    const { body, contentType, filename } = await this.importService.template(
      user,
      format,
      getLocale(request as Request & RequestWithLocale),
    );
    response
      .setHeader("Content-Type", contentType)
      .setHeader("Content-Disposition", `attachment; filename="${filename}"`)
      .send(body);
  }

  /**
   * F2-IMPORT-02/03. `dryRun` devuelve el reporte sin escribir nada; sin él,
   * importa. El contenido viaja como texto en JSON y no como multipart: evita
   * una dependencia de parseo de formularios por un endpoint que se usa poco.
   */
  @Post("import")
  @HttpCode(200)
  @RequirePermissions("products:manage")
  import(
    @Body(new ZodValidationPipe(importProductsSchema, "products.invalid_body"))
    dto: ImportProductsDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.importService.run(
      user,
      dto.content,
      {
        format: dto.format,
        dryRun: dto.dryRun,
        skipErrors: dto.skipErrors,
        // El dry-run responde 200, así que su reporte NO pasa por el filtro de
        // excepciones: el locale tiene que llegar hasta el service para que los
        // errores por fila salgan traducidos igual que los demás.
        locale: getLocale(request as Request & RequestWithLocale),
      },
      metaFrom(request),
    );
  }

  /**
   * F10-QUICKCAT-04. `POST /products/quick` — el borrador de la carga rápida
   * completo: se da de alta TODO o no se da de alta nada.
   *
   * Los errores vuelven por línea, con el código de barras del renglón para
   * encontrarlo de un vistazo. Un 409 suelto en medio de 60 productos no dice
   * cuál falló, y esta pantalla existe justamente para no hacer trabajo a mano.
   */
  @Post("quick")
  @HttpCode(200)
  @RequirePermissions("products:manage")
  quickAdd(
    @Body(new ZodValidationPipe(quickAddSchema, "products.invalid_body"))
    dto: QuickAddDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.quickAddService.run(user, dto, metaFrom(request));
  }

  /**
   * F10-MANFIX-21 — la consulta pasa por el pipe como en todo el API. Antes
   * era `schema.parse()` a mano y un `?page=abc` salía como `ZodError` crudo:
   * el filtro lo contestaba 500 y lo mandaba a Sentry, aunque el error es de
   * quien llama. La consulta cruda se sigue leyendo aparte, solo para los
   * filtros por campo personalizado (`?attr.laboratorio=<id>`), que no se
   * fijan en el esquema porque el tenant inventa los campos (LEY de
   * genericidad): `z.object` los deja pasar sin quejarse.
   */
  @Get()
  @RequirePermissions("products:read")
  list(
    @Query(new ZodValidationPipe(listProductsQuerySchema, "products.invalid_list_query"))
    query: ListProductsQuery,
    @Query() rawQuery: Record<string, string>,
    @CurrentUser() user: AuthUser,
  ) {
    const attributeFilters = Object.fromEntries(
      Object.entries(rawQuery)
        .filter(([key]) => key.startsWith("attr."))
        .map(([key, value]) => [key.slice("attr.".length), value]),
    );
    return this.productsService.list(user, query, attributeFilters);
  }

  /**
   * F10-QUICKCAT-02. `GET /products/barcode-lookup?code=` — lo que el lector
   * manda en la carga rápida: primero el catálogo del negocio, y solo si no
   * está, el catálogo global de códigos de barras.
   *
   * ⚠️ Va ANTES de `@Get(":id")` a propósito: Nest resuelve por orden de
   * declaración y «barcode-lookup» caería en `findOne` como si fuera un uuid.
   *
   * Es `products:manage` porque solo la usa quien está dando de alta catálogo.
   */
  @Get("barcode-lookup")
  @RequirePermissions("products:manage")
  barcodeLookup(
    @Query(new ZodValidationPipe(barcodeLookupQuerySchema, "products.invalid_query"))
    query: BarcodeLookupQuery,
    @CurrentUser() user: AuthUser,
  ) {
    return this.barcodeCatalogService.lookup(user, query.code);
  }

  @Get(":id")
  @RequirePermissions("products:read")
  findOne(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.productsService.findOne(user, id);
  }

  @Post()
  @RequirePermissions("products:manage")
  create(
    @Body(new ZodValidationPipe(createProductSchema, "products.invalid_body"))
    dto: CreateProductDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.productsService.create(user, dto, metaFrom(request));
  }

  /**
   * S7.3. `POST /products/deactivate` — varios productos fuera del catálogo de
   * una vez, desde «Agotados». El mismo permiso y la misma regla que
   * desactivar uno; responde 200 aunque alguno no se pueda, diciendo cuál.
   */
  @Post("deactivate")
  @HttpCode(200)
  @RequirePermissions("products:manage")
  deactivate(
    @Body(new ZodValidationPipe(deactivateProductsSchema, "products.invalid_body"))
    dto: DeactivateProductsDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.deactivateProductsService.run(
      user,
      dto.ids,
      metaFrom(request),
      getLocale(request as Request & RequestWithLocale),
    );
  }

  @Patch(":id")
  @RequirePermissions("products:manage")
  update(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(updateProductSchema, "products.invalid_body"))
    dto: UpdateProductDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.productsService.update(user, id, dto, metaFrom(request));
  }

  /**
   * F10-UNITFIX — corregir la unidad base de un producto con historial, sin
   * convertir cantidades (`assertBaseUnitCorrectable`). Pide además
   * `inventory:manage`: es del dueño, como aprobar un conteo físico, porque
   * cambia cómo se lee todo el kardex del producto. El Encargado no lo tiene.
   *
   * El GET es la vista previa: las mismas reglas (mismo 409) y los números que
   * la pantalla enseña antes de confirmar.
   */
  @Get(":id/base-unit-correction")
  @RequirePermissions("products:manage", "inventory:manage")
  previewBaseUnitCorrection(
    @UuidParam("id") id: string,
    @Query(new ZodValidationPipe(baseUnitCorrectionSchema, "products.invalid_body"))
    query: BaseUnitCorrectionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.baseUnitCorrectionService.preview(user, id, query.baseUnit);
  }

  @Post(":id/base-unit-correction")
  @RequirePermissions("products:manage", "inventory:manage")
  async correctBaseUnit(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(baseUnitCorrectionSchema, "products.invalid_body"))
    dto: BaseUnitCorrectionDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    await this.baseUnitCorrectionService.correct(user, id, dto.baseUnit, metaFrom(request));
    return this.productsService.findOne(user, id);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermissions("products:manage")
  async remove(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    await this.productsService.remove(user, id, metaFrom(request));
  }

  @Get(":id/presentations")
  @RequirePermissions("products:read")
  listPresentations(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.presentationsService.list(user, id);
  }

  @Post(":id/presentations")
  @RequirePermissions("products:manage")
  createPresentation(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(createPresentationSchema, "products.invalid_body"))
    dto: CreatePresentationDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.presentationsService.create(user, id, dto, metaFrom(request));
  }

  @Patch(":id/presentations/:presentationId")
  @RequirePermissions("products:manage")
  updatePresentation(
    @UuidParam("id") id: string,
    @UuidParam("presentationId") presentationId: string,
    @Body(new ZodValidationPipe(updatePresentationSchema, "products.invalid_body"))
    dto: UpdatePresentationDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.presentationsService.update(user, id, presentationId, dto, metaFrom(request));
  }

  /**
   * Borrado REAL, no baja lógica: solo pasa si nadie usó la presentación. La
   * predeterminada, la última y (desde F3/F4) una ya usada devuelven 409 — para
   * esas el camino es desactivar.
   */
  @Delete(":id/presentations/:presentationId")
  @HttpCode(204)
  @RequirePermissions("products:manage")
  async removePresentation(
    @UuidParam("id") id: string,
    @UuidParam("presentationId") presentationId: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    await this.presentationsService.remove(user, id, presentationId, metaFrom(request));
  }

  @Get(":id/composition")
  @RequirePermissions("products:read")
  getComposition(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.compositionService.get(user, id);
  }

  // F9-PLANLIST-03: armar un compuesto es de Pro. Leerlo no se bloquea (LEY
  // del guard: la historia propia siempre se ve); un Basic con un compuesto
  // heredado del trial lo sigue viendo y vendiendo, pero no lo edita.
  @RequiresFeature("compositions")
  @Post(":id/composition")
  @HttpCode(200)
  @RequirePermissions("products:manage")
  replaceComposition(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(replaceCompositionSchema, "products.invalid_body"))
    dto: ReplaceCompositionDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.compositionService.replace(user, id, dto, metaFrom(request));
  }

  @Get(":id/availability")
  @RequirePermissions("products:read")
  availability(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @CurrentUserScope() scope: UserScope,
  ) {
    // El alcance viaja: las unidades armables son las que ESTE usuario puede
    // armar con el stock que administra, no las del negocio entero.
    return this.compositionService.availability(user, id, undefined, scope);
  }

  @Get(":id/cost-estimate")
  @RequirePermissions("products:read")
  costEstimate(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.compositionService.costEstimate(user, id);
  }
}
