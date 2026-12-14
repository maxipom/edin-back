import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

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
  constructor(private readonly prisma: PrismaService) {}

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
