import { z } from 'zod';
import { SessionModality } from '../generated/prisma/enums.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

export const REGISTRY_TABS = ['TREATMENT', 'ADMISSION', 'CLOSED'] as const;
export type RegistryTab = (typeof REGISTRY_TABS)[number];

/** PRIORITY: what needs attention first, or the newest closed ones. */
export const REGISTRY_SORTS = ['PRIORITY', 'NAME', 'OLDEST'] as const;
export type RegistrySort = (typeof REGISTRY_SORTS)[number];

/** Rows of a page (HU-21, criterion 8). */
export const PAGE_SIZE = 20;

/** Body of POST /patient-registry/search. */
export const registrySearchSchema = z.object({
  tab: z.enum(REGISTRY_TABS, 'INVALID'),
  q: z.string('INVALID').trim().max(100, 'TOO_LONG').default(''),
  therapistId: z.uuid('INVALID').optional(),
  areaId: z.uuid('INVALID').optional(),
  modality: z.enum(SessionModality, 'INVALID').optional(),
  sort: z.enum(REGISTRY_SORTS, 'INVALID').default('PRIORITY'),
  page: z.int('INVALID').min(1, 'INVALID').max(10_000, 'INVALID').default(1),
});
export type RegistrySearch = z.infer<typeof registrySearchSchema>;
