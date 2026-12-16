import { ConflictException, Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { nameKey } from '../common/name-key.js';
import {
  type DocumentSigner,
  type DocumentType,
  Prisma,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { DocumentTypeInput } from './document-types.schemas.js';

/** A document type as the "Documentos requeridos" tab shows it. */
export interface DocumentTypeView {
  id: string;
  name: string;
  /** Empty: "No lleva firma". */
  signers: DocumentSigner[];
  expires: boolean;
  /** Comes with the system: no "more actions" menu (HU-53, criterion 8). */
  isSystem: boolean;
}

const toView = (row: DocumentType): DocumentTypeView => ({
  id: row.id,
  name: row.name,
  signers: row.signers,
  expires: row.expires,
  isSystem: row.isSystem,
});

/** The fields the activity log keeps before and after a change. */
const logged = (row: DocumentType) => ({
  name: row.name,
  signers: row.signers,
  expires: row.expires,
});

/**
 * Document types added by the center (HU-53). Only professional types are
 * managed here; system types can't be changed.
 */
@Injectable()
export class DocumentTypesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /**
   * "Agregar documento" (HU-53, criterion 7): created right away, last in
   * the list and unchecked for every role. Checking it for the current role
   * is saved later with the role's "Guardar cambios" (HU-12).
   */
  async create(
    input: DocumentTypeInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<DocumentTypeView> {
    const row = await saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        const last = await tx.documentType.aggregate({
          _max: { position: true },
        });
        const row = await tx.documentType.create({
          data: {
            name: input.name,
            nameKey: nameKey(input.name),
            signers: input.signers,
            expires: input.expires,
            position: (last._max.position ?? 0) + 1,
          },
        });
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'document_type_created',
            entity: 'DocumentType',
            entityId: row.id,
            outcome: 'success',
            details: JSON.stringify({ after: logged(row) }),
            origin,
          },
          tx,
        );
        return row;
      }),
    );
    return toView(row);
  }
}

/** The unique-name violation → 409 { fields: { name: "TAKEN" } } (HU-53, criterion 5). */
async function saveUnique<T>(save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      throw new ConflictException({
        statusCode: 409,
        code: 'VALIDATION',
        fields: { name: 'TAKEN' },
      });
    }
    throw err;
  }
}
