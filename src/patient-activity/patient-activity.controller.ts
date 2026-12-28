import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type ActivityQuery,
  activityQuerySchema,
  fieldValidationPipe,
} from './patient-activity.schemas.js';
import {
  type ActivityPage,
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
}
