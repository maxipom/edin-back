import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import {
  PERMISSIONS,
  type Permission,
  permissionsOf,
} from '../auth/permissions.js';
import {
  type DocumentSigner,
  type DocumentType,
  type PermissionCode,
  Prisma,
  type RoleKey,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TEAM_MEMBERS } from '../team/member.js';
import { roleNameKey } from './role-name.js';
import type { RoleInput } from './roles.schemas.js';

/** A row of the "Roles y permisos" list (HU-10, criterion 3). */
export interface RoleSummary {
  id: string;
  name: string;
  description: string | null;
  /** People who have it: active, disabled or invited. */
  memberCount: number;
  /** Dirección: can't be deactivated (criterion 9). */
  isDirection: boolean;
  /** "Documentos requeridos (5)" (HU-12). */
  requiredDocumentCount: number;
}

/** A row of the "Documentos requeridos" tab (HU-12). */
export interface RoleDocumentTypeOption {
  id: string;
  name: string;
  /** Empty: "No lleva firma". */
  signers: DocumentSigner[];
  expires: boolean;
  /** Checked: everyone with the role must have it in their file. */
  required: boolean;
  /** Comes with the system: no "more actions" menu (HU-53, criterion 8). */
  isSystem: boolean;
}

/** The role page (HU-10, criterion 5; HU-11). */
export interface RoleDetail extends RoleSummary {
  permissions: Permission[];
  /** Checked and disabled in the form: Dirección keeps the team and roles ones. */
  lockedPermissions: Permission[];
  /** Every professional document type, in screen order. */
  documentTypes: RoleDocumentTypeOption[];
}

/** Who counts as "having" a role: everyone on the team, also disabled. */
export const ROLE_HOLDERS = TEAM_MEMBERS;

/** Document types that can be required: professional and active. */
const REQUIRABLE = {
  scope: 'PROFESSIONAL',
  active: true,
} satisfies Prisma.DocumentTypeWhereInput;

const roleInclude = {
  _count: {
    select: {
      users: { where: { user: ROLE_HOLDERS } },
      documentTypes: { where: { documentType: REQUIRABLE } },
    },
  },
} satisfies Prisma.RoleInclude;

const roleDetailInclude = {
  ...roleInclude,
  permissions: true,
  documentTypes: { select: { documentTypeId: true } },
} satisfies Prisma.RoleInclude;

type RoleRow = Prisma.RoleGetPayload<{ include: typeof roleInclude }>;
type RoleDetailRow = Prisma.RoleGetPayload<{
  include: typeof roleDetailInclude;
}>;

/**
 * Permissions Dirección can't lose (HU-11, criterion 5). Besides roles, the
 * team ones: without them nobody could invite or disable members until
 * someone gave them back (Maxi's decision, 15/12/2026).
 */
const DIRECTION_LOCKED: PermissionCode[] = [
  'TEAM_VIEW',
  'TEAM_MANAGE',
  'ROLES_MANAGE',
];

function lockedOf(row: { key: RoleKey | null }): PermissionCode[] {
  return row.key === 'DIRECTION' ? DIRECTION_LOCKED : [];
}

function toDetail(row: RoleDetailRow, catalog: DocumentType[]): RoleDetail {
  const required = new Set(row.documentTypes.map((d) => d.documentTypeId));
  return {
    ...toSummary(row),
    documentTypes: catalog.map((d) => ({
      id: d.id,
      name: d.name,
      signers: d.signers,
      expires: d.expires,
      required: required.has(d.id),
      isSystem: d.isSystem,
    })),
    permissions: permissionsOf([row]),
    lockedPermissions: lockedOf(row).map((code) => PERMISSIONS[code]),
  };
}

function toSummary(row: RoleRow): RoleSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    memberCount: row._count.users,
    isDirection: row.key === 'DIRECTION',
    requiredDocumentCount: row._count.documentTypes,
  };
}

/**
 * "Roles y permisos" (HU-10). Roles are never deleted: "Dar de baja" marks
 * them inactive (ADR-005), and every change goes to the activity log.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** Active roles, broadest scope first (base roles), then by creation. */
  async list(): Promise<RoleSummary[]> {
    const rows = await this.prisma.role.findMany({
      where: { active: true },
      include: roleInclude,
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toSummary);
  }

  async get(id: string): Promise<RoleDetail> {
    return this.detail(await this.findActive(id));
  }

  /** Creates a role (criterion 4). New roles go after the existing ones. */
  async create(
    input: RoleInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<RoleDetail> {
    const last = await this.prisma.role.aggregate({ _max: { priority: true } });
    // The role and its log row are saved together (ADR-004).
    const row = await this.saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        const row = await tx.role.create({
          data: {
            name: input.name,
            nameKey: roleNameKey(input.name),
            description: input.description,
            priority: (last._max.priority ?? 0) + 1,
          },
          include: roleDetailInclude,
        });
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'role_created',
            entity: 'Role',
            entityId: row.id,
            outcome: 'success',
            details: JSON.stringify({
              after: { name: row.name, description: row.description },
            }),
            origin,
          },
          tx,
        );
        return row;
      }),
    );
    return this.detail(row);
  }

  /** "Modificar rol" (criterion 6). The log keeps the values before and after. */
  async update(
    id: string,
    input: RoleInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<RoleDetail> {
    const before = await this.findActive(id);
    const row = await this.saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        const row = await tx.role.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: roleNameKey(input.name),
            description: input.description,
          },
          include: roleDetailInclude,
        });
        if (
          before.name !== row.name ||
          before.description !== row.description
        ) {
          await this.activityLog.record(
            {
              actorId: actor.personId,
              action: 'role_updated',
              entity: 'Role',
              entityId: id,
              outcome: 'success',
              details: JSON.stringify({
                before: { name: before.name, description: before.description },
                after: { name: row.name, description: row.description },
              }),
              origin,
            },
            tx,
          );
        }
        return row;
      }),
    );
    return this.detail(row);
  }

  /**
   * "Guardar cambios" in the Permisos tab (HU-11). Replaces the whole set:
   * the join rows of unchecked permissions are removed (the log keeps the
   * set before and after). Dirección always keeps the team and roles
   * permissions. Sessions
   * read permissions from the database, so the change applies on the next
   * request of everyone with the role (criterion 4).
   */
  async setPermissions(
    id: string,
    codes: PermissionCode[],
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<RoleDetail> {
    const row = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM role WHERE id = ${id}::uuid AND active FOR UPDATE`;
      if (!locked) throw notFound();
      const current = await tx.role.findUniqueOrThrow({
        where: { id },
        include: { permissions: true },
      });
      const wanted = new Set([...codes, ...lockedOf(current)]);
      await tx.rolePermission.deleteMany({
        where: { roleId: id, permission: { notIn: [...wanted] } },
      });
      await tx.rolePermission.createMany({
        data: [...wanted].map((permission) => ({ roleId: id, permission })),
        skipDuplicates: true,
      });
      const row = await tx.role.findUniqueOrThrow({
        where: { id },
        include: roleDetailInclude,
      });
      // Logged in the same transaction: a permission change never goes
      // unrecorded (ADR-004).
      const previous = current.permissions
        .map((p) => PERMISSIONS[p.permission])
        .sort();
      const after = permissionsOf([row]);
      if (previous.join() !== after.join()) {
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'role_permissions_updated',
            entity: 'Role',
            entityId: id,
            outcome: 'success',
            details: JSON.stringify({
              before: { permissions: previous },
              after: { permissions: after },
            }),
            origin,
          },
          tx,
        );
      }
      return row;
    });
    return this.detail(row);
  }

  /**
   * "Guardar cambios" in the "Documentos requeridos" tab (HU-12). Replaces
   * the whole set, like permissions; an empty set is valid. Every id must
   * be an active professional document type (else 400 VALIDATION). Files
   * and pending items of the people with the role are computed from these
   * rows, so they update right away.
   */
  async setDocumentTypes(
    id: string,
    documentTypeIds: string[],
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<RoleDetail> {
    const wanted = [...new Set(documentTypeIds)];
    const names = (list: { documentType: { name: string } }[]) =>
      list
        .map((d) => d.documentType.name)
        .sort((a, b) => a.localeCompare(b, 'es'));
    const row = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM role WHERE id = ${id}::uuid AND active FOR UPDATE`;
      if (!locked) throw notFound();
      // Shared lock on the types: deleting one (HU-54) waits for this save,
      // or this save waits and then finds it inactive.
      if (wanted.length > 0) {
        await tx.$queryRaw`
          SELECT id FROM document_type WHERE id = ANY(${wanted}::uuid[]) FOR SHARE`;
      }
      const valid = await tx.documentType.count({
        where: { ...REQUIRABLE, id: { in: wanted } },
      });
      if (valid !== wanted.length) {
        throw new BadRequestException({
          statusCode: 400,
          code: 'VALIDATION',
          fields: { documentTypeIds: 'INVALID' },
        });
      }
      const before = await tx.roleDocumentType.findMany({
        where: { roleId: id },
        select: { documentType: { select: { name: true } } },
      });
      await tx.roleDocumentType.deleteMany({
        where: { roleId: id, documentTypeId: { notIn: wanted } },
      });
      await tx.roleDocumentType.createMany({
        data: wanted.map((documentTypeId) => ({ roleId: id, documentTypeId })),
        skipDuplicates: true,
      });
      const now = await tx.roleDocumentType.findMany({
        where: { roleId: id },
        select: { documentType: { select: { name: true } } },
      });
      const previous = names(before);
      const current = names(now);
      if (previous.join('\n') !== current.join('\n')) {
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'role_document_types_updated',
            entity: 'Role',
            entityId: id,
            outcome: 'success',
            details: JSON.stringify({
              before: { documentTypes: previous },
              after: { documentTypes: current },
            }),
            origin,
          },
          tx,
        );
      }
      return tx.role.findUniqueOrThrow({
        where: { id },
        include: roleDetailInclude,
      });
    });
    return this.detail(row);
  }

  /**
   * "Dar de baja rol" (criteria 7 to 9): never Dirección, and only when
   * nobody has it. The check and the change happen under a row lock, so a
   * role can't be assigned and deactivated at the same time.
   */
  async deactivate(
    id: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM role WHERE id = ${id}::uuid AND active FOR UPDATE`;
      if (!locked) throw notFound();
      const role = await tx.role.findUniqueOrThrow({
        where: { id },
        include: roleInclude,
      });
      if (role.key === 'DIRECTION') {
        throw new ConflictException({ statusCode: 409, code: 'ROLE_LOCKED' });
      }
      if (role._count.users > 0) {
        throw new ConflictException({
          statusCode: 409,
          code: 'ROLE_IN_USE',
          memberCount: role._count.users,
        });
      }
      await tx.role.update({ where: { id }, data: { active: false } });
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'role_deactivated',
          entity: 'Role',
          entityId: id,
          outcome: 'success',
          origin,
        },
        tx,
      );
    });
  }

  private async detail(row: RoleDetailRow): Promise<RoleDetail> {
    return toDetail(row, await this.documentCatalog());
  }

  private documentCatalog(): Promise<DocumentType[]> {
    return this.prisma.documentType.findMany({
      where: REQUIRABLE,
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
  }

  private async findActive(id: string): Promise<RoleDetailRow> {
    const row = await this.prisma.role.findFirst({
      where: { id, active: true },
      include: roleDetailInclude,
    });
    if (!row) throw notFound();
    return row;
  }

  /** Turns the unique-name violation into 409 NAME_TAKEN (criterion 4). */
  private async saveUnique<T>(save: () => Promise<T>): Promise<T> {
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
}

function notFound() {
  return new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
}
