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
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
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
}

/** The role page (HU-10, criterion 5). */
export type RoleDetail = RoleSummary;

/** Who counts as "having" a role. */
export const ROLE_HOLDERS = {} satisfies Prisma.UserWhereInput;

const roleInclude = {
  _count: { select: { users: { where: { user: ROLE_HOLDERS } } } },
} satisfies Prisma.RoleInclude;

type RoleRow = Prisma.RoleGetPayload<{ include: typeof roleInclude }>;

function toSummary(row: RoleRow): RoleSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    memberCount: row._count.users,
    isDirection: row.key === 'DIRECTION',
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
    return toSummary(await this.findActive(id));
  }

  /** Creates a role (criterion 4). New roles go after the existing ones. */
  async create(
    input: RoleInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<RoleDetail> {
    const last = await this.prisma.role.aggregate({ _max: { priority: true } });
    const row = await this.saveUnique(() =>
      this.prisma.role.create({
        data: {
          name: input.name,
          nameKey: roleNameKey(input.name),
          description: input.description,
          priority: (last._max.priority ?? 0) + 1,
        },
        include: roleInclude,
      }),
    );
    await this.activityLog.record({
      actorId: actor.personId,
      action: 'role_created',
      entity: 'Role',
      entityId: row.id,
      outcome: 'success',
      details: JSON.stringify({
        after: { name: row.name, description: row.description },
      }),
      origin,
    });
    return toSummary(row);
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
      this.prisma.role.update({
        where: { id },
        data: {
          name: input.name,
          nameKey: roleNameKey(input.name),
          description: input.description,
        },
        include: roleInclude,
      }),
    );
    if (before.name !== row.name || before.description !== row.description) {
      await this.activityLog.record({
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
      });
    }
    return toSummary(row);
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
    });
    await this.activityLog.record({
      actorId: actor.personId,
      action: 'role_deactivated',
      entity: 'Role',
      entityId: id,
      outcome: 'success',
      origin,
    });
  }

  private async findActive(id: string): Promise<RoleRow> {
    const row = await this.prisma.role.findFirst({
      where: { id, active: true },
      include: roleInclude,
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
