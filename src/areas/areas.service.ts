import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** An item of a list to choose from (areas, roles). */
export interface Option {
  id: string;
  name: string;
}

/**
 * Clinical areas (Psicología, Psicopedagogía…). For now read-only: they come
 * from the seed and are edited later with "Manage areas" (HU-13).
 */
@Injectable()
export class AreasService {
  constructor(private readonly prisma: PrismaService) {}

  /** Active areas, alphabetically. Inactive ones (ADR-005) aren't offered. */
  active(): Promise<Option[]> {
    return this.prisma.area.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
  }
}
