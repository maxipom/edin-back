import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { UpdateProfileInput } from './profile.schemas.js';

/** "Mi perfil" (HU-51): what the center has registered about you. */
export interface Profile {
  firstName: string;
  lastName: string;
  preferredName: string | null;
  pronouns: string | null;
  email: string;
  /** Active roles, Dirección first, like the team page. */
  roles: string[];
  areas: string[];
  /** The latest version you accepted; null before the first login. */
  terms: { version: string; acceptedAt: string } | null;
}

@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /**
   * "Modificar mis datos" (HU-55, criteria 1 to 6): the person changes
   * their own chosen name and pronouns; nothing else. The last save wins
   * against Dirección's edit (criterion 10). The change and its log row
   * (before, after, who) are saved together (criterion 13).
   */
  async update(
    user: SessionUser,
    input: UpdateProfileInput,
    origin: RequestOrigin,
  ): Promise<Profile> {
    await this.prisma.$transaction(async (tx) => {
      const [before] = await tx.$queryRaw<
        { preferred_name: string | null; pronouns: string | null }[]
      >`SELECT preferred_name, pronouns FROM person
        WHERE id = ${user.personId}::uuid FOR UPDATE`;
      if (!before) throw new Error('The session has no person');
      const was = {
        preferredName: before.preferred_name,
        pronouns: before.pronouns,
      };
      if (
        was.preferredName === input.preferredName &&
        was.pronouns === input.pronouns
      ) {
        return;
      }
      await tx.person.update({
        where: { id: user.personId },
        data: input,
      });
      await this.activityLog.record(
        {
          actorId: user.personId,
          action: 'profile_updated',
          entity: 'Person',
          entityId: user.personId,
          outcome: 'success',
          details: JSON.stringify({ before: was, after: input }),
          origin,
        },
        tx,
      );
    });
    return this.get(user.id);
  }

  /**
   * The signed-in person's profile. Read only and not logged (criterion 8):
   * it's your own data.
   */
  async get(userId: string): Promise<Profile> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        person: true,
        roles: {
          where: { role: { active: true } },
          include: { role: true },
        },
        areas: {
          where: { area: { active: true } },
          include: { area: true },
        },
        termsAcceptances: {
          orderBy: { acceptedAt: 'desc' },
          take: 1,
          include: { termsVersion: true },
        },
      },
    });
    const accepted = user.termsAcceptances[0];
    return {
      firstName: user.person.firstName,
      lastName: user.person.lastName,
      preferredName: user.person.preferredName,
      pronouns: user.person.pronouns,
      email: user.email,
      roles: user.roles
        .map((r) => r.role)
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.name),
      areas: user.areas
        .map((a) => a.area.name)
        .sort((a, b) => a.localeCompare(b, 'es')),
      terms: accepted
        ? {
            version: accepted.termsVersion.version,
            acceptedAt: accepted.acceptedAt.toISOString(),
          }
        : null,
    };
  }
}
