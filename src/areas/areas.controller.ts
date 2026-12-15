import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type AreaInput,
  areaInputSchema,
  fieldValidationPipe,
} from './areas.schemas.js';
import {
  type AreaSummary,
  AreasService,
  type Option,
} from './areas.service.js';

@Controller('areas')
@UseGuards(PermissionGuard)
export class AreasController {
  constructor(private readonly areas: AreasService) {}

  /**
   * GET /areas → active areas, for the Equipo filter (HU-05). Same
   * permission as the team list.
   */
  @Get()
  @RequirePermission('team.view')
  list(): Promise<Option[]> {
    return this.areas.active();
  }

  /** GET /areas/summary → the Áreas tab of "Roles y permisos" (HU-13). */
  @Get('summary')
  @RequirePermission('roles.manage')
  summary(): Promise<AreaSummary[]> {
    return this.areas.list();
  }

  /**
   * POST /areas { name } → 201 the new area.
   * 400 → { code: "VALIDATION", fields } · 409 → { fields: { name: "TAKEN" } }
   */
  @Post()
  @RequirePermission('roles.manage')
  create(
    @Body({ schema: areaInputSchema, pipes: [fieldValidationPipe] })
    body: AreaInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AreaSummary> {
    return this.areas.create(body, session.user, originOf(req));
  }

  /** PATCH /areas/:id { name } → the renamed area. Same errors as POST. */
  @Patch(':id')
  @RequirePermission('roles.manage')
  rename(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: areaInputSchema, pipes: [fieldValidationPipe] })
    body: AreaInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AreaSummary> {
    return this.areas.rename(id, body, session.user, originOf(req));
  }

  /**
   * POST /areas/:id/deactivate → 204.
   * 409 → { code: "AREA_IN_USE", count } while someone has it.
   */
  @Post(':id/deactivate')
  @HttpCode(204)
  @RequirePermission('roles.manage')
  deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.areas.deactivate(id, session.user, originOf(req));
  }
}
