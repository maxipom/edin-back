import type { SessionUser } from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';
import { readableRecords, recordScopeOf } from './clinical-access.js';
import { centerDay } from './clinical-dates.js';

/**
 * Reading a clinical record of someone else (HU-30): Dirección lets a
 * therapist of the same patient, for a month. What readableRecords() gives
 * is what they treat; this is apart so "Mis pacientes", the writing and the
 * documents never mix both.
 */

/** Given, not removed, and not expired: `expiresOn` is the last day. */
export const notEnded = (today = centerDay(new Date())) =>
  ({
    endedAt: null,
    expiresOn: { gte: new Date(today) },
  }) satisfies Prisma.RecordAccessWhereInput;

/**
 * The ones they can read without treating them. Only while they treat the
 * patient themselves, whatever the row says (criterion 8).
 */
export const grantedRecords = (user: SessionUser) =>
  ({
    therapistId: { not: user.id },
    accesses: { some: { readerId: user.id, ...notEnded() } },
    patient: {
      clinicalRecords: { some: { therapistId: user.id, closedAt: null } },
    },
  }) satisfies Prisma.ClinicalRecordWhereInput;

/** Every record they can open: theirs, and the ones they were let read. */
export function openableRecords(
  user: SessionUser,
): Prisma.ClinicalRecordWhereInput | null {
  const own = readableRecords(user);
  // Prisma ignores an empty filter inside an OR: "all" goes alone.
  if (!own || recordScopeOf(user) === 'all') return own;
  return { OR: [own, grantedRecords(user)] };
}

/** Whether they were let read this one. */
export async function wasLetRead(
  db: Pick<Prisma.TransactionClient, 'clinicalRecord'>,
  user: SessionUser,
  recordId: string,
): Promise<boolean> {
  if (!recordScopeOf(user)) return false;
  const found = await db.clinicalRecord.count({
    where: { id: recordId, ...grantedRecords(user) },
  });
  return found > 0;
}

/**
 * Ends what someone could read, when they stop treating the patient or lose
 * their account. The expired ones already ended on their own.
 */
export async function endAccesses(
  tx: Pick<Prisma.TransactionClient, 'recordAccess'>,
  where: { readerId: string; patientId?: string },
  endReason: 'TREATMENT_CLOSED' | 'USER_DISABLED',
  endedById: string,
): Promise<void> {
  await tx.recordAccess.updateMany({
    where: {
      readerId: where.readerId,
      ...notEnded(),
      ...(where.patientId
        ? { clinicalRecord: { patientId: where.patientId } }
        : {}),
    },
    data: { endedAt: new Date(), endReason, endedById },
  });
}
