import { z } from 'zod';
import { passwordSchema } from '../onboarding/onboarding.schemas.js';

/** "Enviar enlace" (HU-04, criterion 2). */
export const requestResetSchema = z.object({
  email: z
    .string({ error: 'INVALID_EMAIL' })
    .trim()
    .toLowerCase()
    .pipe(z.email('INVALID_EMAIL').max(254, 'INVALID_EMAIL')),
});
export type RequestResetInput = z.infer<typeof requestResetSchema>;

/** Same rules as the first login (criterion 8). */
export const resetPasswordSchema = z.object({ password: passwordSchema });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
