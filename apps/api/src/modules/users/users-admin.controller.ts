import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, Req } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { UuidParam } from "../../common/http/uuid-param.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator";
import { PasskeysService } from "../auth/passkeys/passkeys.service";
import { SessionsService } from "../auth/sessions/sessions.service";
import type { AuthUser } from "../auth/types/auth-user";
import { AllowedInFreeTier } from "../billing/decorators/allowed-in-free-tier.decorator";
import { CheckPlanLimit } from "../billing/decorators/check-plan-limit.decorator";
import { type CreateUserDto, createUserSchema } from "./dto/create-user.dto";
import {
  type ReplaceWarehouseScopeDto,
  replaceWarehouseScopeSchema,
} from "./dto/replace-warehouse-scope.dto";
import { type UpdateUserDto, updateUserSchema } from "./dto/update-user.dto";
import { UsersAdminService } from "./users-admin.service";
import { WarehouseScopeService } from "./warehouse-scope.service";

function metaFrom(request: Request) {
  return { ip: request.ip, userAgent: request.headers["user-agent"] };
}

// F1-RBAC-03. Distinto de `UsersController` (`PATCH /me`, self-service) —
// acá vive el CRUD administrativo, todo protegido por `users:manage`/
// `users:read` (PermissionsGuard global).
@ApiTags("users")
@Controller("users")
export class UsersAdminController {
  constructor(
    private readonly usersAdminService: UsersAdminService,
    private readonly warehouseScopeService: WarehouseScopeService,
    private readonly passkeys: PasskeysService,
    private readonly sessions: SessionsService,
  ) {}

  @CheckPlanLimit("users")
  @Post()
  @RequirePermissions("users:manage")
  create(
    @Body(new ZodValidationPipe(createUserSchema, "users.invalid_body")) dto: CreateUserDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.usersAdminService.create(user, dto, metaFrom(request));
  }

  @Get()
  @RequirePermissions("users:read")
  list(@CurrentUser() user: AuthUser) {
    return this.usersAdminService.list(user);
  }

  /**
   * F2-SCOPE-02 (CU-SYS-04). Lista VACÍA = sin restricción: el interceptor le
   * da todos los almacenes (default permisivo). No es "no ve nada".
   */
  @Get(":id/warehouse-scope")
  @RequirePermissions("users:manage")
  getWarehouseScope(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.warehouseScopeService.get(user, id);
  }

  @Put(":id/warehouse-scope")
  @RequirePermissions("users:manage")
  replaceWarehouseScope(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(replaceWarehouseScopeSchema, "users.invalid_body"))
    dto: ReplaceWarehouseScopeDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.warehouseScopeService.replace(user, id, dto.warehouseIds, metaFrom(request));
  }

  /** F10-PASSKEY: con qué entra esta persona, para decidir si hay que quitárselo. */
  @Get(":id/passkeys")
  @RequirePermissions("users:manage")
  listPasskeys(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.passkeys.listOf(user, id);
  }

  /**
   * F10-PASSKEY: perdió su celular y sus códigos. Se permite sin plan vigente:
   * nadie debe quedarse fuera de su cuenta por eso.
   */
  @Post(":id/passkeys/reset")
  @HttpCode(200)
  @RequirePermissions("users:manage")
  @AllowedInFreeTier()
  resetPasskeys(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.passkeys.resetOf(user, id, metaFrom(request));
  }

  /** F10-SESS: dónde tiene abierta su cuenta. */
  @Get(":id/sessions")
  @RequirePermissions("users:manage")
  listSessions(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.sessions.listOf(user, id);
  }

  /** F10-SESS: cerrarlas todas, sin suspenderlo. Se permite sin plan vigente. */
  @Delete(":id/sessions")
  @RequirePermissions("users:manage")
  @AllowedInFreeTier()
  closeSessions(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.sessions.closeOf(user, id, null, metaFrom(request));
  }

  @Delete(":id/sessions/:familyId")
  @RequirePermissions("users:manage")
  @AllowedInFreeTier()
  closeSession(
    @UuidParam("id") id: string,
    @UuidParam("familyId") familyId: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.sessions.closeOf(user, id, familyId, metaFrom(request));
  }

  @Get(":id")
  @RequirePermissions("users:read")
  findOne(@UuidParam("id") id: string, @CurrentUser() user: AuthUser) {
    return this.usersAdminService.findOne(user, id);
  }

  @Patch(":id")
  @RequirePermissions("users:manage")
  update(
    @UuidParam("id") id: string,
    @Body(new ZodValidationPipe(updateUserSchema, "users.invalid_body")) dto: UpdateUserDto,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.usersAdminService.update(user, id, dto, metaFrom(request));
  }

  // 200, no 201: es una transición de estado sobre un recurso existente, no
  // una creación (default de Nest para @Post sería 201).
  @Post(":id/suspend")
  @HttpCode(200)
  @RequirePermissions("users:manage")
  suspend(@UuidParam("id") id: string, @CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.usersAdminService.suspend(user, id, metaFrom(request));
  }

  // Gap S1: re-emitir la invitación cuando el mail se pierde o vence.
  // `users:manage` (el mismo permiso que la creó) y 200 — igual que
  // suspend/reactivate, es una acción sobre un recurso existente.
  @Post(":id/resend-invitation")
  @HttpCode(200)
  @RequirePermissions("users:manage")
  resendInvitation(
    @UuidParam("id") id: string,
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
  ) {
    return this.usersAdminService.resendInvitation(user, id, metaFrom(request));
  }

  @Post(":id/reactivate")
  @HttpCode(200)
  @RequirePermissions("users:manage")
  reactivate(@UuidParam("id") id: string, @CurrentUser() user: AuthUser, @Req() request: Request) {
    return this.usersAdminService.reactivate(user, id, metaFrom(request));
  }
}
