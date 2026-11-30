import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import type { AuthUser } from "../auth/types/auth-user";
import { RequiresModule } from "../billing/decorators/requires-module.decorator";
import type { CashMovementRow } from "../pos/cash-movements.service";
import type { CashboxPayment } from "../pos/cashbox-expenses";
import {
  type CancelCashboxPaymentDto,
  type CreateCashboxEntryDto,
  type CreateCashboxPaymentDto,
  type CreateCashboxWithdrawalDto,
  cancelCashboxPaymentSchema,
  cashboxIdempotencyKeySchema,
  createCashboxEntrySchema,
  createCashboxPaymentSchema,
  createCashboxWithdrawalSchema,
} from "./dto/expense-cashbox.dto";
import { type CashboxCategories, ExpenseCategoriesService } from "./expense-categories.service";
import { ExpensesService } from "./expenses.service";

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

/**
 * F10-CASHREASON-04 — lo que la caja usa del catálogo de Gastos: con qué
 * categorías se paga y el pago mismo. Todo entra por el módulo de Gastos
 * (`/expenses/cashbox/*`, decisión 7): Gastos importa al POS, nunca al revés,
 * y sin el módulo responde 402, también al leer. Los endpoints del POS no
 * cambian su contrato.
 *
 * El permiso es `pos:sell`, el del cajero (decisión 5: sin permiso nuevo).
 * Lo que protege el pago es lo mismo que protege un retiro: SU turno abierto,
 * la marca que el dueño puso en la categoría y el código de autorización del
 * negocio.
 *
 * Se registra ANTES que `ExpensesController` en `ExpensesModule`, como las
 * categorías: así ninguna ruta fija de aquí cae en un `:id` de allá.
 */
@ApiTags("expenses")
@RequiresModule("expenses")
@Controller("expenses/cashbox")
export class ExpensesCashboxController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly categories: ExpenseCategoriesService,
  ) {}

  /**
   * Las categorías del diálogo de efectivo: activas y con «Desde la caja», de
   * gasto (pagos), de entrada y (F10-CASHCAT-01) de retiro.
   */
  @Get("categories")
  @RequirePermissions("pos:sell")
  listCategories(@CurrentUser() user: AuthUser): Promise<CashboxCategories> {
    return this.categories.forCashbox(user);
  }

  /**
   * Paga desde la caja. La cabecera `Idempotency-Key` es obligatoria: la
   * repetida con la misma llave devuelve el MISMO gasto (201), sin otro folio.
   */
  @Post()
  @RequirePermissions("pos:sell")
  pay(
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(createCashboxPaymentSchema, "expenses.invalid_body"))
    dto: CreateCashboxPaymentDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashboxPayment> {
    const llave = cashboxIdempotencyKeySchema.safeParse(idempotencyKey);
    if (!llave.success) {
      throw new BadRequestException({ message: "expenses.cashbox_idempotency_key_invalid" });
    }
    return this.expenses.createFromCashbox(user, dto, llave.data, metaFrom(request));
  }

  /**
   * F10-CASHREASON-05 — una entrada al cajón con motivo del catálogo (una
   * categoría de entrada de efectivo). Responde el movimiento, con su
   * categoría. No pide código, como cualquier entrada.
   */
  @Post("entries")
  @RequirePermissions("pos:sell")
  createEntry(
    @Body(new ZodValidationPipe(createCashboxEntrySchema, "expenses.invalid_body"))
    dto: CreateCashboxEntryDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashMovementRow> {
    return this.expenses.createEntryFromCashbox(user, dto, metaFrom(request));
  }

  /**
   * F10-CASHCAT-01 — un retiro del cajón con motivo del catálogo (una
   * categoría de retiro de efectivo): un traslado, nunca un gasto. Responde el
   * movimiento con su categoría (201). Pide el código del negocio, como
   * cualquier retiro.
   */
  @Post("withdrawals")
  @RequirePermissions("pos:sell")
  createWithdrawal(
    @Body(new ZodValidationPipe(createCashboxWithdrawalSchema, "expenses.invalid_body"))
    dto: CreateCashboxWithdrawalDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashMovementRow> {
    return this.expenses.createWithdrawalFromCashbox(user, dto, metaFrom(request));
  }

  /**
   * F10-CASHREASON-06 — el cajero anula SU pago, de SU turno abierto, con
   * motivo y sin código. El dueño lo sigue anulando desde Gastos.
   */
  @Post(":id/cancel")
  @HttpCode(200)
  @RequirePermissions("pos:sell")
  cancel(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(cancelCashboxPaymentSchema, "expenses.invalid_body"))
    dto: CancelCashboxPaymentDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ): Promise<CashboxPayment> {
    return this.expenses.cancelFromCashbox(user, id, dto, metaFrom(request));
  }
}
