import { Test } from '@nestjs/testing';
import { TerminusModule } from '@nestjs/terminus';
import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { DatabaseHealthIndicator } from './database.health.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('HealthController', () => {
  // PrismaService is replaced by a test double: no real database needed.
  async function setup(queryRaw: () => Promise<unknown>) {
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        DatabaseHealthIndicator,
        { provide: PrismaService, useValue: { $queryRaw: vi.fn(queryRaw) } },
      ],
    }).compile();
    return moduleRef.get(HealthController);
  }

  it('returns ok when the database responds', async () => {
    const controller = await setup(() => Promise.resolve([{ '?column?': 1 }]));
    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      info: { database: { status: 'up' } },
    });
  });

  it('throws 503 when the database does not respond', async () => {
    const controller = await setup(() =>
      Promise.reject(new Error('connection refused')),
    );
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
