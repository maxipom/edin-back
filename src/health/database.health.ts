import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Custom database health indicator: runs SELECT 1 through Prisma.
 * We use our own instead of Terminus' PrismaHealthIndicator because that one
 * first tries a MongoDB command and decides based on the error text.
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
