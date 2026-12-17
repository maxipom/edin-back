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
  fieldValidationPipe,
  type InviteMemberInput,
  inviteMemberSchema,
  type UpdateMemberInput,
  updateMemberSchema,
} from './team.schemas.js';
import { InvitationRateLimit } from '../throttling/rate-limits.js';
import {
  type Member,
  type MemberDetail,
  type Option,
  TeamService,
} from './team.service.js';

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

  /**
   * GET /team/members/:userId → the member page (HU-06).
   * 404 → { code: "NOT_FOUND" } (old link, cancelled invitation).
   */
  @Get('members/:userId')
  @RequirePermission('team.view')
  member(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
  ): Promise<MemberDetail> {
    return this.team.member(userId, session.user);
  }

  /**
   * PATCH /team/members/:userId { firstName, lastName, email, roleIds, areaIds }
   * → { member, invitationResent } (HU-07).
   * 400/422 → { code: "VALIDATION", fields } (email "LOCKED" if not invited)
   * 409 → { fields: { roleIds: "LAST_DIRECTION" } } or { code: "EMAIL_TAKEN" }
   * 503 → { code: "MAIL_FAILED" }: saved, but the new invitation didn't go out.
   */
  @Patch('members/:userId')
  @RequirePermission('team.manage')
  update(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body({ schema: updateMemberSchema, pipes: [fieldValidationPipe] })
    body: UpdateMemberInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<{ member: MemberDetail; invitationResent: boolean }> {
    return this.team.update(userId, body, session.user, originOf(req));
  }

  /**
   * POST /team/members/:userId/disable → the member, now disabled (HU-08).
   * 409 → { code: "SELF" | "NOT_ACTIVE" } or { fields: { roleIds: "LAST_DIRECTION" } }
   */
  @Post('members/:userId/disable')
  @HttpCode(200)
  @RequirePermission('team.manage')
  disable(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<MemberDetail> {
    return this.team.disable(userId, session.user, originOf(req));
  }

  /** POST /team/members/:userId/enable → the member, active again (HU-08). */
  @Post('members/:userId/enable')
  @HttpCode(200)
  @RequirePermission('team.manage')
  enable(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<MemberDetail> {
    return this.team.enable(userId, session.user, originOf(req));
  }

  /**
   * POST /team/members/:userId/invitation/cancel → 204 (HU-08, criterion 8).
   * 409 → { code: "NOT_PENDING" } (they already joined).
   */
  @Post('members/:userId/invitation/cancel')
  @HttpCode(204)
  @RequirePermission('team.manage')
  cancelInvitation(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.team.cancelInvitation(userId, session.user, originOf(req));
  }

  /**
   * GET /team/functions → role names for the "Función" filter (HU-05,
   * criterion 6). Same permission as the team list.
   */
  @Get('functions')
  @RequirePermission('team.view')
  functions(): Promise<string[]> {
    return this.team.functions();
  }

  /** GET /team/options → roles and areas for the invitation form. */
  @Get('options')
  @RequirePermission('team.manage')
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
  @RequirePermission('team.manage')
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
  @RequirePermission('team.manage')
  @InvitationRateLimit()
  resend(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<Member> {
    return this.team.resend(userId, session.user, originOf(req));
  }
}
