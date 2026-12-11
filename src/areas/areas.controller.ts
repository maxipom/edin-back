import { Controller, Get, UseGuards } from '@nestjs/common';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import { AreasService, type Option } from './areas.service.js';

@Controller('areas')
@UseGuards(PermissionGuard)
export class AreasController {
  constructor(private readonly areas: AreasService) {}

  /**
   * GET /areas → active areas. Today only the Equipo screen uses them (the
   * "Área o función" filter, HU-05), so they ask for the same permission.
   * When another screen needs them, its permission goes here too.
   */
  @Get()
  @RequirePermission('team.view')
  list(): Promise<Option[]> {
    return this.areas.active();
  }
}
