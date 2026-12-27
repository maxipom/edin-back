import type { SessionUser } from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';
import { recordScopeOf } from './clinical-access.js';

/**
 * The admissions whose form the viewer may open from the patient's page
 * ("Ver ficha", HU-16), newest first. Dirección: all of them. A therapist:
 * the ones of their own records and, for a record opened without admission
 * (HU-57), the latest one there was. Another one would tell them that
 * someone else treats the patient (HU-22, criterion 5).
 */
export async function patientFormIds(
  db: Pick<Prisma.TransactionClient, 'admission' | 'clinicalRecord'>,
  user: SessionUser,
  patientId: string,
): Promise<string[]> {
  const scope = recordScopeOf(user);
  if (!scope) return [];
  const admissions = await db.admission.findMany({
    where: { patientId, assignedAt: { not: null } },
    orderBy: { assignedAt: 'desc' },
    select: { id: true, assignedAt: true, clinicalRecordId: true },
  });
  if (scope === 'all') return admissions.map((a) => a.id);
  const own = await db.clinicalRecord.findMany({
    where: { patientId, therapistId: user.id },
    select: { id: true, createdAt: true },
  });
  const ids = new Set(
    own.map(
      (r) =>
        (
          admissions.find((a) => a.clinicalRecordId === r.id) ??
          admissions.find((a) => a.assignedAt! <= r.createdAt)
        )?.id,
    ),
  );
  return admissions.filter((a) => ids.has(a.id)).map((a) => a.id);
}
