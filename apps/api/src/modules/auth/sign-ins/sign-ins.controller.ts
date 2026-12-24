import { Controller, Get, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";
import { RequiresModule } from "../../billing/decorators/requires-module.decorator";
import { CurrentUser } from "../decorators/current-user.decorator";
import { RequirePermissions } from "../decorators/require-permissions.decorator";
import type { AuthUser } from "../types/auth-user";
import { type SignInsQueryDto, signInsQuerySchema } from "./sign-ins.dto";
import { SignInsService } from "./sign-ins.service";

/** F10-SIGNINS — Sistema → Inicios de sesión, desde Plus. */
@ApiTags("auth")
@Controller("auth/sign-ins")
@RequiresModule("sign_in_history")
@RequirePermissions("users:manage")
export class SignInsController {
  constructor(private readonly signIns: SignInsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(signInsQuerySchema, "auth.invalid_body")) query: SignInsQueryDto,
  ) {
    return this.signIns.list(user, query);
  }
}
