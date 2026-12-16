import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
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
  DocumentTypesService,
  type DocumentTypeView,
} from './document-types.service.js';

/**
 * Document types added by the center (HU-53), managed from the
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
}
