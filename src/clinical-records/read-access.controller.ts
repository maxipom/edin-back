import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type AccessInput,
  accessSchema,
  fieldValidationPipe,
} from './clinical-records.schemas.js';
import {
  type AccessOptions,
  ReadAccessService,
} from './read-access.service.js';

/**
 * Letting another therapist read a record (HU-30). Only Dirección
 * (records.manage): the rest get 403 RECORD_FORBIDDEN, and it's logged.
 */
@Controller('clinical-records/:id')
export class ReadAccessController {
  constructor(private readonly readAccess: ReadAccessService) {}

  /** GET …/access-options → { candidates, until }. */
  @Get('access-options')
  options(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AccessOptions> {
    return this.readAccess.options(id, session.user, originOf(req));
  }

  /**
   * POST …/accesses { therapistId } → 204. 409 THERAPIST_UNAVAILABLE |
   * ALREADY_GRANTED.
   */
  @Post('accesses')
  @HttpCode(204)
  grant(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: accessSchema, pipes: [fieldValidationPipe] })
    { therapistId }: AccessInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.readAccess.grant(id, therapistId, session.user, originOf(req));
  }

  /** DELETE …/accesses/:accessId → 204. */
  @Delete('accesses/:accessId')
  @HttpCode(204)
  revoke(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('accessId', new ParseUUIDPipe()) accessId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.readAccess.revoke(id, accessId, session.user, originOf(req));
  }
}
