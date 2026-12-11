import type { ActivityLogService } from '../activity-log/activity-log.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { TermsService } from './terms.service.js';

const V1 = { id: 'v1', version: '2026-12-11', text: 'Texto' };
const USER = { id: 'u1', personId: 'p1' };
const ORIGIN = { ip: '10.0.0.1', userAgent: 'test' };

function setup() {
  const prisma = {
    termsVersion: { findFirst: vi.fn().mockResolvedValue(V1) },
    termsAcceptance: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    activityLog: { count: vi.fn().mockResolvedValue(1) },
  };
  const activityLog = { record: vi.fn() };
  const service = new TermsService(
    prisma as unknown as PrismaService,
    activityLog as unknown as ActivityLogService,
  );
  return { service, prisma, activityLog };
}

describe('TermsService', () => {
  afterEach(() => vi.useRealTimers());

  it('reads the version in force once a minute, not on every request', async () => {
    vi.useFakeTimers();
    const { service, prisma } = setup();
    await service.current();
    await service.current();
    expect(prisma.termsVersion.findFirst).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_001);
    await service.current();
    expect(prisma.termsVersion.findFirst).toHaveBeenCalledTimes(2);
  });

  it('only counts versions already published', async () => {
    const { service, prisma } = setup();
    await service.current();
    expect(prisma.termsVersion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { publishedAt: { lte: expect.any(Date) } },
      }),
    );
  });

  it('records the acceptance with IP and device, and logs it', async () => {
    const { service, prisma, activityLog } = setup();
    await service.accept(USER, V1.version, ORIGIN);
    expect(prisma.termsAcceptance.createMany).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        termsVersionId: 'v1',
        ip: '10.0.0.1',
        userAgent: 'test',
      },
      skipDuplicates: true,
    });
    expect(activityLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'terms_accepted', entityId: 'v1' }),
    );
  });

  it('if the log failed after saving the acceptance, the retry logs it', async () => {
    const { service, prisma, activityLog } = setup();
    activityLog.record.mockRejectedValueOnce(new Error('database down'));
    await expect(service.accept(USER, V1.version, ORIGIN)).rejects.toThrow();

    // The retry finds the acceptance already saved, but no log entry.
    prisma.termsAcceptance.createMany.mockResolvedValue({ count: 0 });
    prisma.activityLog.count.mockResolvedValue(0);
    await service.accept(USER, V1.version, ORIGIN);
    expect(activityLog.record).toHaveBeenCalledTimes(2);
  });

  it('accepting twice records and logs it once', async () => {
    const { service, prisma, activityLog } = setup();
    prisma.termsAcceptance.createMany.mockResolvedValue({ count: 0 });
    await service.accept(USER, V1.version, ORIGIN);
    expect(activityLog.record).not.toHaveBeenCalled();
  });

  it('refuses a version that is no longer in force (TERMS_OUTDATED)', async () => {
    const { service, prisma } = setup();
    await expect(
      service.accept(USER, 'old-version', ORIGIN),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'TERMS_OUTDATED' },
    });
    expect(prisma.termsAcceptance.createMany).not.toHaveBeenCalled();
  });
});
