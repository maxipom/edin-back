import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ActivityLogService } from './activity-log.service.js';

describe('ActivityLogService when the log can’t be written', () => {
  const event = {
    actorId: 'person-1',
    action: 'clinical_record_viewed',
    entity: 'clinical_record',
    entityId: 'record-1',
    outcome: 'success' as const,
    origin: { ip: '10.0.0.1' },
  };
  const create = vi.fn().mockRejectedValue(new Error('row with private data'));
  const service = new ActivityLogService({
    activityLog: { create },
  } as unknown as PrismaService);

  afterEach(() => vi.restoreAllMocks());

  it('a read goes on, and the error names only the action and ids', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await expect(service.recordBestEffort(event)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
    const line = String(error.mock.calls[0]?.[0]);
    expect(line).toContain('clinical_record_viewed');
    expect(line).toContain('record-1');
    expect(line).not.toContain('private data');
    expect(line).not.toContain('10.0.0.1');
  });

  it('record() fails, so a signature isn’t saved without its row', async () => {
    await expect(service.record(event)).rejects.toThrow();
  });
});
