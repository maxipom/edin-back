import { z } from 'zod';

/**
 * Body of POST /roles and PATCH /roles/:id (HU-10, criteria 4 and 6).
 * Messages are codes; the front end picks the Spanish text.
 */
export const roleInputSchema = z.object({
  name: z
    .string({ error: 'REQUIRED' })
    .trim()
    .min(1, 'REQUIRED')
    .max(60, 'TOO_LONG'),
  // Empty means "no description".
  description: z
    .string({ error: 'INVALID' })
    .trim()
    .max(200, 'TOO_LONG')
    .nullish()
    .transform((d) => (d ? d : null)),
});

export type RoleInput = z.infer<typeof roleInputSchema>;

export { fieldValidationPipe } from '../common/field-validation.pipe.js';
