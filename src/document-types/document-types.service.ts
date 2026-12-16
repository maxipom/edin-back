import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
import { TEAM_MEMBERS } from '../team/member.js';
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

/** What deleting a type affects (HU-54, criteria 4 and 6). */
export interface DocumentTypeUsage {
  /** Active roles that require it, alphabetically. */
  roles: string[];
  /**
   * Files already uploaded of this type. There is no uploads model until
   * the documentation stories, so it's always 0 for now.
   */
  uploadedCount: number;
}

/** Answer of deleting a type (HU-54, criterion 7). */
export interface DocumentTypeDeleted {
  /** People whose file (legajo) and pending items were recalculated. */
  peopleCount: number;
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

/** Users whose file requires the type: anyone holding an active role that asks for it. */
const holdersOf = (id: string) =>
  ({
    ...TEAM_MEMBERS,
    roles: {
      some: {
        role: { active: true, documentTypes: { some: { documentTypeId: id } } },
      },
    },
  }) satisfies Prisma.UserWhereInput;

/**
 * Document types added by the center (HU-53, HU-54). Only professional
 * types are managed here. System types can't be changed; deleting is a
 * soft delete (ADR-005) and never touches uploaded files.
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
        // Two adds at once wait for each other, so each one is last.
        await tx.$queryRaw`
          SELECT id FROM document_type ORDER BY position DESC LIMIT 1 FOR UPDATE`;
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

  /**
   * "Modificar documento" (HU-54, criteria 2 to 5). Changing signers or
   * expiry applies to what is uploaded from now on.
   */
  async update(
    id: string,
    input: DocumentTypeInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<DocumentTypeView> {
    const row = await saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        // Locked so a delete at the same time can't be undone by this save.
        const before = await lockEditable(tx, id);
        const row = await tx.documentType.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: nameKey(input.name),
            signers: input.signers,
            expires: input.expires,
          },
        });
        const [was, now] = [logged(before), logged(row)];
        if (JSON.stringify(was) !== JSON.stringify(now)) {
          await this.activityLog.record(
            {
              actorId: actor.personId,
              action: 'document_type_updated',
              entity: 'DocumentType',
              entityId: id,
              outcome: 'success',
              details: JSON.stringify({ before: was, after: now }),
              origin,
            },
            tx,
          );
        }
        return row;
      }),
    );
    return toView(row);
  }

  /** What the modify and delete dialogs tell (HU-54, criteria 4 and 6). */
  async usage(id: string): Promise<DocumentTypeUsage> {
    await this.findEditable(id);
    return {
      roles: await this.rolesRequiring(this.prisma, id),
      uploadedCount: 0,
    };
  }

  /**
   * "Eliminar documento" (HU-54, criteria 6 to 8). The type leaves every
   * role (its checkboxes are removed) and the files and pending items are
   * recalculated from that. Uploaded files are never deleted.
   */
  async deactivate(
    id: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<DocumentTypeDeleted> {
    return this.prisma.$transaction(async (tx) => {
      const row = await lockEditable(tx, id);
      const roles = await this.rolesRequiring(tx, id);
      const peopleCount = await tx.user.count({ where: holdersOf(id) });
      await tx.roleDocumentType.deleteMany({ where: { documentTypeId: id } });
      await tx.documentType.update({
        where: { id },
        data: { active: false, nameKey: null },
      });
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'document_type_deleted',
          entity: 'DocumentType',
          entityId: id,
          outcome: 'success',
          details: JSON.stringify({ before: { ...logged(row), roles } }),
          origin,
        },
        tx,
      );
      return { peopleCount };
    });
  }

  private async rolesRequiring(
    db: Pick<Prisma.TransactionClient, 'role'>,
    id: string,
  ): Promise<string[]> {
    const rows = await db.role.findMany({
      where: { active: true, documentTypes: { some: { documentTypeId: id } } },
      select: { name: true },
    });
    return rows.map((r) => r.name).sort((a, b) => a.localeCompare(b, 'es'));
  }

  /** Active, professional and added by the center; else 404. */
  private async findEditable(id: string): Promise<DocumentType> {
    const row = await this.prisma.documentType.findFirst({
      where: { id, active: true, isSystem: false, scope: 'PROFESSIONAL' },
    });
    if (!row) throw notFound();
    return row;
  }
}

/** Locks an active type added by the center; else 404. */
async function lockEditable(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<DocumentType> {
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM document_type
    WHERE id = ${id}::uuid AND active AND NOT is_system
      AND scope = 'PROFESSIONAL' FOR UPDATE`;
  if (!locked) throw notFound();
  return tx.documentType.findUniqueOrThrow({ where: { id } });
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

function notFound() {
  return new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
}
