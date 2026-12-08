import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Indicador propio de salud de la base: corre un SELECT 1 con Prisma.
 * Usamos uno propio en vez del PrismaHealthIndicator de Terminus porque ese
 * prueba primero un comando de MongoDB y decide por el texto del error.
 */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly healthIndicator: HealthIndicatorService,
    private readonly prisma: PrismaService,
  ) {}

  pingCheck<const Key extends string>(key: Key, timeoutMs = 1500) {
    return this.healthIndicator
      .check(key)
      .attempt(async () => {
        await this.prisma.$queryRaw`SELECT 1`;
      })
      .withTimeout(timeoutMs);
  }
}
