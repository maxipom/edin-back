import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Env } from '../config/env.js';

/**
 * For the few transactions with dozens of queries, like assigning a
 * therapist. By default Prisma cancels one that takes more than 5 s and, with
 * the database far from the server, each query takes more than 100 ms. Not
 * for every transaction: they hold a row that others are waiting for.
 */
export const LONG_TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

/**
 * The app's only Prisma client. Each PrismaClient has its own connection
 * pool, so a single one is created and injected wherever it's needed.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
