import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  fieldValidationPipe,
  type RoleDocumentTypesInput,
  roleDocumentTypesSchema,
  type RoleInput,
  roleInputSchema,
  type RolePermissionsInput,
  rolePermissionsSchema,
} from './roles.schemas.js';
import {
  type RoleDetail,
  RolesService,
  type RoleSummary,
} from './roles.service.js';

/**
 * "Roles y permisos" (HU-10 to HU-12), part of "Gestión de equipo". Every
 * endpoint needs "Gestionar roles y permisos".
 */
@Controller('roles')
@UseGuards(PermissionGuard)
@RequirePermission('roles.manage')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  /** GET /roles → the active roles (criterion 3). */
  @Get()
  list(): Promise<RoleSummary[]> {
    return this.roles.list();
  }

  /** GET /roles/:id → the role page. 404 if it doesn't exist or was deactivated. */
  @Get(':id')
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<RoleDetail> {
    return this.roles.get(id);
  }

  /**
   * POST /roles { name, description? } → 201 the new role.
   * 400 → { code: "VALIDATION", fields } · 409 → { fields: { name: "TAKEN" } }
   */
  @Post()
  create(
    @Body({ schema: roleInputSchema, pipes: [fieldValidationPipe] })
    body: RoleInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<RoleDetail> {
    return this.roles.create(body, session.user, originOf(req));
  }

  /** PATCH /roles/:id { name, description? } → same errors as creating. */
  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: roleInputSchema, pipes: [fieldValidationPipe] })
    body: RoleInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<RoleDetail> {
    return this.roles.update(id, body, session.user, originOf(req));
  }

  /**
   * PUT /roles/:id/permissions { permissions: ["team.view", …] } → the role
   * with its new permissions (HU-11). 400 → { code: "VALIDATION" } for
   * unknown codes.
   */
  @Put(':id/permissions')
  setPermissions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: rolePermissionsSchema, pipes: [fieldValidationPipe] })
    body: RolePermissionsInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<RoleDetail> {
    return this.roles.setPermissions(
      id,
      body.permissions,
      session.user,
      originOf(req),
    );
  }

  /**
   * PUT /roles/:id/document-types { documentTypeIds: [uuid, …] } → the role
   * with its required documents (HU-12). 400 → { code: "VALIDATION" } for
   * unknown, inactive or institutional types.
   */
  @Put(':id/document-types')
  setDocumentTypes(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: roleDocumentTypesSchema, pipes: [fieldValidationPipe] })
    body: RoleDocumentTypesInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<RoleDetail> {
    return this.roles.setDocumentTypes(
      id,
      body.documentTypeIds,
      session.user,
      originOf(req),
    );
  }

  /**
   * POST /roles/:id/deactivate → 204.
   * 409 → { code: "ROLE_IN_USE", memberCount } or { code: "ROLE_LOCKED" } (Dirección).
   */
  @Post(':id/deactivate')
  @HttpCode(204)
  deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.roles.deactivate(id, session.user, originOf(req));
  }
}
