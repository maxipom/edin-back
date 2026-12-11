import { z } from 'zod';

/**
 * The new password (HU-03, criterion 9): at least 8 characters, an uppercase
 * letter and a number. The front end checks the same rules as you type;
 * this is the check that counts. Errors are codes, as in the other forms.
 */
export const passwordSchema = z
  .string({ error: 'REQUIRED' })
  .min(8, 'TOO_SHORT')
  .max(128, 'TOO_LONG')
  .regex(/\p{Lu}/u, 'NO_UPPERCASE')
  .regex(/\d/, 'NO_NUMBER');

export const createPasswordSchema = z.object({ password: passwordSchema });
export type CreatePasswordInput = z.infer<typeof createPasswordSchema>;
