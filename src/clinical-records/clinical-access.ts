import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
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

/** The user may read this record (HU-24, criterion 10). */
export function canRead(
  user: SessionUser,
  record: { therapistId: string } | null,
): boolean {
  const scope = recordScopeOf(user);
  if (!record || !scope) return false;
  return scope === 'all' || record.therapistId === user.id;
}

/**
 * The user is the treating therapist: the only one who writes evolutions
 * and diagnoses, also when they have other roles (HU-25, criterion 1).
 */
export function treats(
  user: SessionUser,
  record: { therapistId: string },
): boolean {
  return (
    record.therapistId === user.id &&
    user.permissions.includes(PERMISSIONS.RECORDS_TREAT)
  );
}

/** Dirección over other people's records (records.manage). */
export function manages(user: SessionUser): boolean {
  return user.permissions.includes(PERMISSIONS.RECORDS_MANAGE);
}

/**
 * "Ver cambios" (HU-32). It tells everything of a patient, so it also takes
 * seeing every record: with only their own ones, it would tell a therapist
 * who else treats the patient.
 */
export const viewsActivity = (user: SessionUser) =>
  user.permissions.includes(PERMISSIONS.ACTIVITY_VIEW) &&
  recordScopeOf(user) === 'all';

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

/** "Tu acceso a esta historia clínica venció el [fecha]." (HU-30). */
export const accessExpired = (expiredOn: string) =>
  new ForbiddenException({
    statusCode: 403,
    code: 'RECORD_ACCESS_EXPIRED',
    expiredOn,
  });

/**
 * Why a record can't be opened, or changed: the same answer for a record of
 * someone else and one that doesn't exist, unless the viewer can see every
 * record anyway.
 */
export const recordDenial = (user: SessionUser, record: object | null) =>
  !record && recordScopeOf(user) === 'all' ? notFound() : recordForbidden();

/**
 * 409 with a code: the request is fine, but the record isn't as the person
 * saw it (someone closed it, the draft changed…). The front end picks the
 * text; `extra` brings what the text needs.
 */
export const conflict = (code: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ statusCode: 409, code, ...extra });

export const notFound = () =>
  new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
