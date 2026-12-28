import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  fieldValidationPipe,
  type RegistrySearch,
  registrySearchSchema,
} from './patient-registry.schemas.js';
import {
  PatientRegistryService,
  type RegistryOptions,
  type RegistryPage,
} from './patient-registry.service.js';

/** "Registro general de pacientes" (HU-21): Dirección. */
@Controller('patient-registry')
export class PatientRegistryController {
  constructor(private readonly registry: PatientRegistryService) {}

  /**
   * POST /patient-registry/search { tab, q, therapistId, areaId, modality,
   * sort, page }. A POST although it only reads, as in admissions: names and
   * DNIs in a URL end up in the access logs of the hosting.
   */
  @Post('search')
  @HttpCode(200)
  async search(
    @Body({ schema: registrySearchSchema, pipes: [fieldValidationPipe] })
    body: RegistrySearch,
    @CurrentSession() { user }: ValidSession,
    @Req() req: Request,
  ): Promise<RegistryPage> {
    const origin = originOf(req);
    await this.registry.authorize(user, origin);
    return this.registry.search(body, user, origin);
  }

  /** GET /patient-registry/options → therapists and areas of the filters. */
  @Get('options')
  async options(
    @CurrentSession() { user }: ValidSession,
    @Req() req: Request,
  ): Promise<RegistryOptions> {
    await this.registry.authorize(user, originOf(req));
    return this.registry.options();
  }
}
