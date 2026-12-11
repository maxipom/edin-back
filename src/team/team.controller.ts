import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
  fieldValidationPipe,
  type InviteMemberInput,
  inviteMemberSchema,
} from './team.schemas.js';
import { InvitationRateLimit } from '../throttling/rate-limits.js';
import { type Member, type Option, TeamService } from './team.service.js';

/** "Gestión de equipo" module (ADR-001). */
@Controller('team')
@UseGuards(PermissionGuard)
export class TeamController {
  constructor(private readonly team: TeamService) {}

  /** GET /team/members → the cards on the Equipo screen. */
  @Get('members')
  @RequirePermission('team.view')
  members(): Promise<Member[]> {
    return this.team.members();
  }

  /** GET /team/options → roles and areas for the invitation form. */
  @Get('options')
  @RequirePermission('team.invite')
  options(): Promise<{ roles: Option[]; areas: Option[] }> {
    return this.team.options();
  }

  /**
   * POST /team/invitations { firstName, lastName, email, roleIds, areaIds }
   * 201 → the new member, with "Invitación pendiente".
   * 400 → { code: "VALIDATION", fields } · 409 → { code: "EMAIL_TAKEN" }
   * 503 → { code: "MAIL_FAILED" }: saved, but the email didn't go out.
   */
  @Post('invitations')
  @RequirePermission('team.invite')
  @InvitationRateLimit()
  invite(
    @Body({ schema: inviteMemberSchema, pipes: [fieldValidationPipe] })
    body: InviteMemberInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<Member> {
    return this.team.invite(body, session.user, originOf(req));
  }

  /** POST /team/members/:userId/invitation → resend (HU-02, criterion 11). */
  @Post('members/:userId/invitation')
  @HttpCode(200)
  @RequirePermission('team.invite')
  @InvitationRateLimit()
  resend(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<Member> {
    return this.team.resend(userId, session.user, originOf(req));
  }
}
