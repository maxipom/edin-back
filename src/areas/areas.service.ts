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
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AreaInput } from './areas.schemas.js';

/** An item of a list to choose from (areas, roles). */
export interface Option {
  id: string;
  name: string;
}

/**
 * A row of the Áreas tab (HU-13, criterion 3). Patients come with the
 * clinical records module: until then the count is null and the screen
 * shows only people.
 */
export interface AreaSummary extends Option {
  memberCount: number;
  patientCount: number | null;
}

/**
 * Who counts as "in the area": everyone on the team, disabled people
 * included (they keep their areas), but not cancelled invitations.
 */
const AREA_HOLDERS = {
  user: { status: { not: 'INVITATION_CANCELLED' } },
} satisfies Prisma.UserAreaWhereInput;

const summaryInclude = {
  _count: { select: { users: { where: AREA_HOLDERS } } },
} satisfies Prisma.AreaInclude;

type SummaryRow = Prisma.AreaGetPayload<{ include: typeof summaryInclude }>;

const toSummary = (row: SummaryRow): AreaSummary => ({
  id: row.id,
  name: row.name,
  memberCount: row._count.users,
  patientCount: null,
});

/**
 * Clinical areas (Psicología, Psicopedagogía…). The initial ones come from
 * the HU-13 migration; Dirección keeps the list from "Roles y permisos".
 */
@Injectable()
export class AreasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** Active areas, alphabetically. Inactive ones (ADR-005) aren't offered. */
  active(): Promise<Option[]> {
    return this.prisma.area.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
  }

  /** The Áreas tab (criterion 3). */
  async list(): Promise<AreaSummary[]> {
    const rows = await this.prisma.area.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      include: summaryInclude,
    });
    return rows.map(toSummary);
  }

  /** "Nueva área" (criterion 5). */
  async create(
    input: AreaInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<AreaSummary> {
    // The area and its log row are saved together (ADR-004).
    const row = await saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        const row = await tx.area.create({
          data: { name: input.name, nameKey: nameKey(input.name) },
          include: summaryInclude,
        });
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'area_created',
            entity: 'Area',
            entityId: row.id,
            outcome: 'success',
            details: JSON.stringify({ after: { name: row.name } }),
            origin,
          },
          tx,
        );
        return row;
      }),
    );
    return toSummary(row);
  }

  /**
   * "Cambiar nombre" (criterion 6). Everything reads the name from this
   * row, so it changes everywhere at once.
   */
  async rename(
    id: string,
    input: AreaInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<AreaSummary> {
    const before = await this.findActive(id);
    const row = await saveUnique(() =>
      this.prisma.$transaction(async (tx) => {
        const row = await tx.area.update({
          where: { id },
          data: { name: input.name, nameKey: nameKey(input.name) },
          include: summaryInclude,
        });
        if (before.name !== row.name) {
          await this.activityLog.record(
            {
              actorId: actor.personId,
              action: 'area_renamed',
              entity: 'Area',
              entityId: id,
              outcome: 'success',
              details: JSON.stringify({
                before: { name: before.name },
                after: { name: row.name },
              }),
              origin,
            },
            tx,
          );
        }
        return row;
      }),
    );
    return toSummary(row);
  }

  /**
   * "Dar de baja área" (criteria 7 and 8): only when nobody has it. The
   * check and the change happen under a row lock, so an area can't be
   * assigned and deactivated at the same time.
   */
  async deactivate(
    id: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM area WHERE id = ${id}::uuid AND active FOR UPDATE`;
      if (!locked) throw notFound();
      const inUse = await tx.userArea.count({
        where: { areaId: id, ...AREA_HOLDERS },
      });
      if (inUse > 0) {
        throw new ConflictException({
          statusCode: 409,
          code: 'AREA_IN_USE',
          count: inUse,
        });
      }
      await tx.area.update({ where: { id }, data: { active: false } });
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'area_deactivated',
          entity: 'Area',
          entityId: id,
          outcome: 'success',
          origin,
        },
        tx,
      );
    });
  }

  private async findActive(id: string) {
    const row = await this.prisma.area.findFirst({
      where: { id, active: true },
    });
    if (!row) throw notFound();
    return row;
  }
}

/** The unique-name violation → 409 { fields: { name: "TAKEN" } }. */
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
