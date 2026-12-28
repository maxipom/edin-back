import type { SessionUser } from '../auth/session-user.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { CopyRequester, Prisma } from '../generated/prisma/client.js';
import { shownName } from '../clinical-records/clinical-names.js';

/** Ley 26.529, art. 14: 48 hours, counted from the request. */
export const DELIVERY_HOURS = 48;

export const dueAt = (requestedAt: Date) =>
  new Date(requestedAt.getTime() + DELIVERY_HOURS * 60 * 60_000);

/** Dirección: sees the requests, discards them and generates the copies. */
export const issuesCopies = (user: SessionUser) =>
  user.permissions.includes(PERMISSIONS.RECORDS_COPY_ISSUE);

/** The warning Dirección gets on the record (HU-29, criterion 1). */
export interface PendingCopy {
  id: string;
  therapistName: string;
  requester: CopyRequester;
  reason: string;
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
  clinicalRecordId: string,
): Promise<PendingCopy | null> {
  const r = await db.copyRequest.findFirst({
    where: { clinicalRecordId, status: 'PENDING' },
    include: { requestedBy: { select: { person: true } } },
  });
  return (
    r && {
      id: r.id,
      therapistName: shownName(r.requestedBy.person),
      requester: r.requester,
      reason: r.reason,
      dueAt: dueAt(r.createdAt).toISOString(),
    }
  );
}

/** The one they sent. One of whoever treated the patient before isn't told. */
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
