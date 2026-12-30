import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type ActivityExport,
  activityExportSchema,
  type ActivityQuery,
  activityQuerySchema,
  fieldValidationPipe,
} from './patient-activity.schemas.js';
import {
  type ActivityPage,
  type ExportedActivity,
  PatientActivityService,
} from './patient-activity.service.js';

/** "Ver cambios" (HU-32). There is nothing to edit nor delete. */
@Controller('patients/:id/activity')
export class PatientActivityController {
  constructor(private readonly activity: PatientActivityService) {}

  /** GET /patients/:id/activity?record=&kind=&page=&until= */
  @Get()
  list(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query({ schema: activityQuerySchema, pipes: [fieldValidationPipe] })
    query: ActivityQuery,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<ActivityPage> {
    return this.activity.list(id, query, session.user, originOf(req));
  }

  /**
   * POST /patients/:id/activity/export { record?, kind?, until? } → every
   * event with those filters. A POST: it leaves its own row in the log.
   */
  @Post('export')
  @HttpCode(200)
  export(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: activityExportSchema, pipes: [fieldValidationPipe] })
    filters: ActivityExport,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<ExportedActivity> {
    return this.activity.export(id, filters, session.user, originOf(req));
  }
}
