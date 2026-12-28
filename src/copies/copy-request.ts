import type { SessionUser } from '../auth/session-user.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { CopyRequester, Prisma } from '../generated/prisma/client.js';
import { shownName } from '../clinical-records/clinical-names.js';

/** Ley 26.529, art. 14: 48 hours from the moment they asked. */
export const DELIVERY_HOURS = 48;

export const dueAt = (askedAt: Date) =>
  new Date(askedAt.getTime() + DELIVERY_HOURS * 60 * 60_000);

/** Dirección: sees the requests, discards them and generates the copies. */
export const issuesCopies = (user: SessionUser) =>
  user.permissions.includes(PERMISSIONS.RECORDS_COPY_ISSUE);

/** The warning of the patient's page (HU-29, criterion 1). */
export interface PendingCopy {
  id: string;
  therapistName: string;
  requester: CopyRequester;
  reason: string;
  askedAt: string;
  dueAt: string;
}

/** "Copia solicitada el [fecha]" (HU-28, criterion 4). */
export interface OwnCopyRequest {
  id: string;
  requestedAt: string;
}

type Db = Pick<Prisma.TransactionClient, 'copyRequest'>;

export async function pendingCopyOf(
  db: Db,
  patientId: string,
): Promise<PendingCopy | null> {
  const r = await db.copyRequest.findFirst({
    where: { patientId, status: 'PENDING' },
    include: { requestedBy: { select: { person: true } } },
  });
  return (
    r && {
      id: r.id,
      therapistName: shownName(r.requestedBy.person),
      requester: r.requester,
      reason: r.reason,
      askedAt: r.askedAt.toISOString(),
      dueAt: dueAt(r.askedAt).toISOString(),
    }
  );
}

/**
 * The one they sent from this record. One sent from another area isn't
 * told: it would say that someone else treats the patient (criterion 5).
 */
export async function ownCopyRequest(
  db: Db,
  clinicalRecordId: string,
  userId: string,
): Promise<OwnCopyRequest | null> {
  const r = await db.copyRequest.findFirst({
    where: { clinicalRecordId, requestedById: userId, status: 'PENDING' },
    select: { id: true, createdAt: true },
  });
  return r && { id: r.id, requestedAt: r.createdAt.toISOString() };
}
