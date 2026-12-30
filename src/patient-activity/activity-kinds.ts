/**
 * What "Ver cambios" shows of the activity log, by the filter "Acción"
 * (HU-32, criteria 3 and 5). An action that isn't here isn't shown: a new one
 * that concerns a patient is added here and in `activity.ts` of edin-front,
 * which writes the sentence.
 */
export const ACTIVITY_KINDS = {
  ACCESS: [
    'patient_viewed',
    'clinical_record_viewed',
    'patient_form_viewed',
    'admission_viewed',
  ],
  PATIENT_DATA: [
    'patient_form_section_saved',
    'patient_form_section_added',
    'patient_form_section_removed',
  ],
  ADMISSIONS: [
    'admission_created',
    'admission_section_saved',
    'admission_section_added',
    'admission_section_removed',
    'known_person_used',
    'admission_national_id_corrected',
    'patient_assigned',
    'admission_closed',
    'admission_reactivated',
  ],
  RECORDS: [
    'clinical_record_opened',
    'clinical_record_closed',
    'clinical_record_reopened',
    'evolution_draft_discarded',
    'diagnosis_recorded',
    'diagnosis_corrected',
    'record_access_granted',
    'record_access_revoked',
  ],
  SIGNATURES: ['evolution_signed', 'clarification_note_signed'],
  COPIES: [
    'copy_requested',
    'copy_request_cancelled',
    'copy_request_discarded',
    'copy_issued',
    'patient_activity_exported',
  ],
} as const;

export type ActivityKind = keyof typeof ACTIVITY_KINDS;
export const ACTIVITY_KIND_NAMES = Object.keys(
  ACTIVITY_KINDS,
) as ActivityKind[];

/**
 * Asking for more evolutions keeps an opening alive (two hours reading are
 * one visit), but isn't another opening.
 */
export const KEEPS_READING = 'clinical_record_evolutions_viewed';

/** With autosave, one per pause while writing: they're told as one. */
export const SAVES = ['patient_form_section_saved', 'admission_section_saved'];

/** The actions to look for. A denied attempt is always an access. */
export function shownActions(kind?: ActivityKind): string[] {
  const kinds = kind ? [kind] : ACTIVITY_KIND_NAMES;
  return [
    ...kinds.flatMap((k): readonly string[] => ACTIVITY_KINDS[k]),
    ...(kinds.includes('ACCESS') ? [KEEPS_READING] : []),
  ];
}
