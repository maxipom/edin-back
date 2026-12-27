import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { RequirePermission } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import { AdmissionsGuard } from './admission-access.service.js';
import type { AreaTherapists } from '../clinical-records/area-therapists.js';
import { AdmissionOutcomeService } from './admission-outcome.service.js';
import {
  type AdmissionList,
  type AdmissionOptions,
  AdmissionsListService,
} from './admissions-list.service.js';
import {
  type AssignInput,
  assignSchema,
  type CloseInput,
  closeSchema,
  fieldValidationPipe,
  type NameCheckInput,
  nameCheckSchema,
  type NewAdmissionInput,
  newAdmissionSchema,
  type NewSectionInput,
  newSectionSchema,
  type SaveSectionInput,
  saveSectionSchema,
  type SearchInput,
  searchSchema,
} from './admissions.schemas.js';
import {
  type AdmissionPage,
  AdmissionsService,
  type SavedSection,
} from './admissions.service.js';

/**
 * Admissions (HU-14, 15, 17, 18 and 19): Admisión and Dirección. Changes on
 * one that's no longer in progress answer 409 ADMISSION_CHANGED
 * { state: STARTED | CLOSED, byName }.
 */
@Controller('admissions')
@UseGuards(AdmissionsGuard)
@RequirePermission('admissions.register')
export class AdmissionsController {
  constructor(
    private readonly admissions: AdmissionsService,
    private readonly list: AdmissionsListService,
    private readonly outcome: AdmissionOutcomeService,
  ) {}

  /**
   * POST /admissions/search { tab, q, form, inChargeId, limit }. A POST
   * although it only reads: names and DNIs in a URL end up in the access
   * logs of the hosting.
   */
  @Post('search')
  @HttpCode(200)
  search(
    @Body({ schema: searchSchema, pipes: [fieldValidationPipe] })
    body: SearchInput,
    @CurrentSession() session: ValidSession,
  ): Promise<AdmissionList> {
    return this.list.search(body, session.user);
  }

  /** GET /admissions/options → who can be in charge, and today. */
  @Get('options')
  options(@CurrentSession() session: ValidSession): Promise<AdmissionOptions> {
    return this.list.options(session.user);
  }

  /** POST /admissions/name-check { fullName } → { existing }. */
  @Post('name-check')
  @HttpCode(200)
  async nameCheck(
    @Body({ schema: nameCheckSchema, pipes: [fieldValidationPipe] })
    body: NameCheckInput,
  ): Promise<{ existing: { name: string; admittedOn: string } | null }> {
    return { existing: await this.list.sameName(body.fullName) };
  }

  /** GET /admissions/assignment-options → areas with their therapists. */
  @Get('assignment-options')
  @RequirePermission('patients.assign')
  assignmentOptions(): Promise<AreaTherapists[]> {
    return this.outcome.assignmentOptions();
  }

  /** POST /admissions → 201 { id }. */
  @Post()
  create(
    @Body({ schema: newAdmissionSchema, pipes: [fieldValidationPipe] })
    body: NewAdmissionInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<{ id: string }> {
    return this.admissions.create(body, session.user, originOf(req));
  }

  /** GET /admissions/:id → header, sections and answers. */
  @Get(':id')
  open(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AdmissionPage> {
    return this.admissions.open(id, session.user, originOf(req));
  }

  /**
   * PUT /admissions/:id/sections/:sectionId → { admission, duplicate }.
   * 400 VALIDATION { fields: { "<questionId>:<entry>": code } } ·
   * 409 KNOWN_PERSON { name, nationalId, previousAdmissionId }: nothing is
   * saved; the same request with `useKnownPerson` fills the blanks (HU-62).
   */
  @Put(':id/sections/:sectionId')
  saveSection(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sectionId', new ParseUUIDPipe()) sectionId: string,
    @Body({ schema: saveSectionSchema, pipes: [fieldValidationPipe] })
    body: SaveSectionInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<SavedSection> {
    return this.admissions.saveSection(
      id,
      sectionId,
      body,
      session.user,
      originOf(req),
    );
  }

  /**
   * POST /admissions/:id/sections { title, questions: [{ label, type }] } →
   * the admission, with the section at the end (HU-16). 409
   * SECTION_NAME_TAKEN.
   */
  @Post(':id/sections')
  addSection(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: newSectionSchema, pipes: [fieldValidationPipe] })
    body: NewSectionInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AdmissionPage> {
    return this.admissions.addSection(id, body, session.user, originOf(req));
  }

  /** DELETE …/sections/:sectionId → the admission. 409 SECTION_NOT_EMPTY. */
  @Delete(':id/sections/:sectionId')
  removeSection(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sectionId', new ParseUUIDPipe()) sectionId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<AdmissionPage> {
    return this.admissions.removeSection(
      id,
      sectionId,
      session.user,
      originOf(req),
    );
  }

  /**
   * POST /admissions/:id/assign { areaId, therapistId } → 204. 409 NOT_READY
   * | THERAPIST_UNAVAILABLE | KNOWN_PERSON | AREA_TAKEN (to Dirección, with
   * { clinicalRecordId, area, therapistName }).
   */
  @Post(':id/assign')
  @HttpCode(204)
  @RequirePermission('patients.assign')
  assign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: assignSchema, pipes: [fieldValidationPipe] })
    body: AssignInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.outcome.assign(id, body, session.user, originOf(req));
  }

  /** POST /admissions/:id/close { reason } → 204. */
  @Post(':id/close')
  @HttpCode(204)
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: closeSchema, pipes: [fieldValidationPipe] })
    body: CloseInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.outcome.close(id, body, session.user, originOf(req));
  }

  /**
   * POST /admissions/:id/reactivate → 204. 409 ALREADY_OPEN |
   * ADMISSION_STARTED | DUPLICATE_ADMISSION { admissionId, name, admittedOn }.
   */
  @Post(':id/reactivate')
  @HttpCode(204)
  reactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.outcome.reactivate(id, session.user, originOf(req));
  }
}
