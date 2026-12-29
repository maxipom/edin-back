import { z } from 'zod';
import { centerDay } from '../clinical-records/clinical-dates.js';
import { AdmissionForm, SessionModality } from '../generated/prisma/enums.js';
import { isFullName, oneLine } from './admission-form.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';
export {
  type CloseInput,
  closeSchema,
} from '../clinical-records/clinical-records.schemas.js';

const cleanLine = z
  .string({ error: 'REQUIRED' })
  .transform((text) => oneLine(text.replaceAll('\u0000', '')));

/** Body of POST /admissions (HU-14, criteria 1 and 2): dated today. */
export const newAdmissionSchema = z.object({
  form: z.enum(AdmissionForm, 'REQUIRED'),
  judicial: z.boolean('INVALID'),
  fullName: cleanLine.pipe(
    z.string().refine(isFullName, 'REQUIRED').max(200, 'TOO_LONG'),
  ),
  birthDate: z.iso
    .date({ error: (issue) => (issue.input ? 'INVALID' : 'REQUIRED') })
    .refine((day) => day >= '1900-01-01', 'INVALID')
    .refine((day) => day <= centerDay(new Date()), 'FUTURE'),
  modality: z.enum(SessionModality, 'REQUIRED'),
  inChargeId: z.uuid('REQUIRED'),
});
export type NewAdmissionInput = z.infer<typeof newAdmissionSchema>;

/** Body of POST /admissions/name-check. */
export const nameCheckSchema = z.object({
  fullName: cleanLine.pipe(z.string().max(200, 'TOO_LONG')),
});
export type NameCheckInput = z.infer<typeof nameCheckSchema>;

export const ADMISSION_TABS = ['IN_PROGRESS', 'STARTED', 'CLOSED'] as const;
export type AdmissionTab = (typeof ADMISSION_TABS)[number];

/** PRIORITY: the ready ones first, or the newest of the other two tabs. */
export const ADMISSION_SORTS = ['PRIORITY', 'NAME', 'OLDEST'] as const;
export type AdmissionSort = (typeof ADMISSION_SORTS)[number];

/** "Por página" (HU-15). */
const PAGE_SIZES = [10, 20, 50] as const;

/** Body of POST /admissions/search (HU-15, criterion 4). */
export const searchSchema = z.object({
  tab: z.enum(ADMISSION_TABS, 'INVALID'),
  q: cleanLine.pipe(z.string().max(100, 'TOO_LONG')).default(''),
  form: z.enum(['ADULT', 'CHILD', 'JUDICIAL'], 'INVALID').optional(),
  inChargeId: z.uuid('INVALID').optional(),
  sort: z.enum(ADMISSION_SORTS, 'INVALID').default('PRIORITY'),
  page: z.int('INVALID').min(1, 'INVALID').max(10_000, 'INVALID').default(1),
  pageSize: z.literal(PAGE_SIZES, 'INVALID').default(10),
});
export type SearchInput = z.infer<typeof searchSchema>;

/** Body of PUT /admissions/:id/sections/:sectionId: only what changed. */
export const saveSectionSchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: z.uuid('INVALID'),
        entry: z.int('INVALID').min(0, 'INVALID').max(29, 'INVALID'),
        value: z.string('INVALID').nullable(),
      }),
    )
    .max(200, 'INVALID'),
  /** "Usar sus datos" (HU-62). */
  useKnownPerson: z.boolean('INVALID').default(false),
});
export type SaveSectionInput = z.infer<typeof saveSectionSchema>;

/** The same from the patient's page (HU-16). */
export const savePatientSectionSchema = saveSectionSchema.pick({
  answers: true,
});
export type SavePatientSectionInput = z.infer<typeof savePatientSectionSchema>;

/** "Tipo" of the fields people add; the lists are only in the models. */
const ADDED_TYPES = ['SHORT_TEXT', 'LONG_TEXT', 'DATE', 'YES_NO'] as const;

/** Body of POST …/sections: "Agregar sección" (HU-16, criterion 4). */
export const newSectionSchema = z.object({
  title: cleanLine.pipe(z.string().min(1, 'REQUIRED').max(80, 'TOO_LONG')),
  questions: z
    .array(
      z.object({
        label: cleanLine.pipe(
          z.string().min(1, 'REQUIRED').max(120, 'TOO_LONG'),
        ),
        type: z.enum(ADDED_TYPES, 'INVALID'),
      }),
      'INVALID',
    )
    .min(1, 'REQUIRED')
    .max(30, 'TOO_LONG'),
});
export type NewSectionInput = z.infer<typeof newSectionSchema>;

/** Body of POST /admissions/:id/assign (HU-17). */
export const assignSchema = z.object({
  areaId: z.uuid('REQUIRED'),
  therapistId: z.uuid('REQUIRED'),
});
export type AssignInput = z.infer<typeof assignSchema>;
