import type { MemberRow } from './member.js';
import { keepOneDirection } from './team.service.js';

/** A member with or without Dirección, and a fake transaction. */
function setup(othersWithDirection: number) {
  const count = vi.fn().mockResolvedValue(othersWithDirection);
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    user: { count },
  } as unknown as Parameters<typeof keepOneDirection>[0];
  const member = (status: MemberRow['status']) =>
    ({
      id: 'u1',
      status,
      roles: [{ role: { key: 'DIRECTION' } }],
    }) as unknown as MemberRow;
  return { tx, count, member };
}

describe('keepOneDirection (HU-07, criterion 6)', () => {
  it('the only active person with Dirección cannot lose it', async () => {
    const { tx, member } = setup(0);
    await expect(
      keepOneDirection(tx, member('ACTIVE'), [{ key: null }]),
    ).rejects.toMatchObject({
      response: { fields: { roleIds: 'LAST_DIRECTION' } },
    });
  });

  it('with someone else keeping it, it can go', async () => {
    const { tx, member } = setup(1);
    await expect(
      keepOneDirection(tx, member('ACTIVE'), [{ key: null }]),
    ).resolves.toBeUndefined();
  });

  it('keeping Dirección, or not being active, checks nothing', async () => {
    const { tx, count, member } = setup(0);
    await keepOneDirection(tx, member('ACTIVE'), [{ key: 'DIRECTION' }]);
    await keepOneDirection(tx, member('DISABLED'), [{ key: null }]);
    expect(count).not.toHaveBeenCalled();
  });
});
