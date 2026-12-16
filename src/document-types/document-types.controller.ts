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
  type DocumentTypeInput,
  documentTypeInputSchema,
  fieldValidationPipe,
} from './document-types.schemas.js';
import {
  type DocumentTypeDeleted,
  DocumentTypesService,
  type DocumentTypeUsage,
  type DocumentTypeView,
} from './document-types.service.js';

/**
 * Document types added by the center (HU-53, HU-54), managed from the
 * "Documentos requeridos" tab of a role. Same permission as the tab.
 */
@Controller('document-types')
@UseGuards(PermissionGuard)
@RequirePermission('roles.manage')
export class DocumentTypesController {
  constructor(private readonly documentTypes: DocumentTypesService) {}

  /**
   * POST /document-types { name, signers, expires } → 201 the new type.
   * 400 → { code: "VALIDATION", fields } · 409 → { fields: { name: "TAKEN" } }
   */
  @Post()
  create(
    @Body({ schema: documentTypeInputSchema, pipes: [fieldValidationPipe] })
    body: DocumentTypeInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<DocumentTypeView> {
    return this.documentTypes.create(body, session.user, originOf(req));
  }

  /** PATCH /document-types/:id → same errors as POST; 404 for system types. */
  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: documentTypeInputSchema, pipes: [fieldValidationPipe] })
    body: DocumentTypeInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<DocumentTypeView> {
    return this.documentTypes.update(id, body, session.user, originOf(req));
  }

  /** GET /document-types/:id/usage → { roles, uploadedCount }. */
  @Get(':id/usage')
  usage(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<DocumentTypeUsage> {
    return this.documentTypes.usage(id);
  }

  /** POST /document-types/:id/deactivate → { peopleCount }. 404 for system types. */
  @Post(':id/deactivate')
  @HttpCode(200)
  deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<DocumentTypeDeleted> {
    return this.documentTypes.deactivate(id, session.user, originOf(req));
  }
}
