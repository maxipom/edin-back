import { z } from 'zod';
import { ACTIVITY_KIND_NAMES } from './activity-kinds.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/** Query of GET /patients/:id/activity (HU-32). */
export const activityQuerySchema = z.object({
  record: z.uuid('INVALID').optional(),
  kind: z.enum(ACTIVITY_KIND_NAMES, 'INVALID').optional(),
  page: z.coerce
    .number('INVALID')
    .int('INVALID')
    .min(1, 'INVALID')
    .max(100_000, 'INVALID')
    .default(1),
  until: z.iso
    .datetime({ error: 'INVALID' })
    .transform((iso) => new Date(iso))
    .optional(),
});
/** Body of POST /patients/:id/activity/export: the same, without pages. */
export const activityExportSchema = activityQuerySchema.omit({ page: true });
export type ActivityExport = z.infer<typeof activityExportSchema>;

export type ActivityQuery = z.infer<typeof activityQuerySchema>;
