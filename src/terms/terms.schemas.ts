import { z } from 'zod';

/** Body of every "I accept" request: the version the person read. */
export const acceptTermsSchema = z.object({
  version: z.string().min(1).max(50),
});
export type AcceptTermsInput = z.infer<typeof acceptTermsSchema>;
