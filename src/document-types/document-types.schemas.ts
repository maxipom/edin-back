import { z } from 'zod';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/**
 * Body of POST /document-types and PATCH /document-types/:id (HU-53,
 * criteria 3 and 5; HU-54, criterion 2). Messages are codes; the front end
 * picks the Spanish text.
 */
export const documentTypeInputSchema = z.object({
  name: z
    .string({ error: 'REQUIRED' })
    .trim()
    .min(1, 'REQUIRED')
    .max(80, 'TOO_LONG'),
  // "¿Quién lo firma?": none means it isn't signed.
  signers: z
    .array(z.enum(['MEMBER', 'DIRECTION'], { error: 'INVALID' }), {
      error: 'INVALID',
    })
    .max(2, 'INVALID')
    .transform((list) => [...new Set(list)]),
  expires: z.boolean({ error: 'INVALID' }),
});

export type DocumentTypeInput = z.infer<typeof documentTypeInputSchema>;
