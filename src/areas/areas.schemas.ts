import { z } from 'zod';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/**
 * Body of POST /areas and PATCH /areas/:id (HU-13, criteria 5 and 6).
 * Messages are codes; the front end picks the Spanish text.
 */
export const areaInputSchema = z.object({
  name: z
    .string({ error: 'REQUIRED' })
    .trim()
    .min(1, 'REQUIRED')
    .max(60, 'TOO_LONG'),
});

export type AreaInput = z.infer<typeof areaInputSchema>;
