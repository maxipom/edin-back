import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type {
  ActivityEvent,
  RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { SessionUser } from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Who sees clinical records (HU-22 criteria 5 and 8, HU-24 criterion 10):
 * - "all": records.view_all (Dirección) sees every record.
 * - "own": records.treat (Terapeuta) sees only the records they treat.
 * - null: neither, sees nothing.
 */
export type RecordScope = 'all' | 'own';

export function recordScopeOf(user: SessionUser): RecordScope | null {
  if (user.permissions.includes(PERMISSIONS.RECORDS_VIEW_ALL)) return 'all';
  if (user.permissions.includes(PERMISSIONS.RECORDS_TREAT)) return 'own';
  return null;
}

/**
 * The records the viewer may read, to put in the query itself: what isn't
 * loaded can't leak. Null when they can't read any.
 */
export function readableRecords(
  user: SessionUser,
): Prisma.ClinicalRecordWhereInput | null {
  const scope = recordScopeOf(user);
  if (!scope) return null;
  return scope === 'all' ? {} : { therapistId: user.id };
}

/** Who did it, for the activity log: the person and their roles right now. */
export function actorOf(
  user: SessionUser,
  origin: RequestOrigin,
): Pick<ActivityEvent, 'actorId' | 'actorRole' | 'origin'> {
  return {
    actorId: user.personId,
    actorRole: user.roles.join(', ') || undefined,
    origin,
  };
}

/** "No tenés acceso a este paciente." */
export const patientForbidden = () =>
  new ForbiddenException({ statusCode: 403, code: 'PATIENT_FORBIDDEN' });

/** "No tenés acceso a esta historia clínica." */
export const recordForbidden = () =>
  new ForbiddenException({ statusCode: 403, code: 'RECORD_FORBIDDEN' });

export const notFound = () =>
  new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
