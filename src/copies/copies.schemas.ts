import { z } from 'zod';
import {
  password,
  shortText,
} from '../clinical-records/clinical-records.schemas.js';
import { CopyRequester } from '../generated/prisma/enums.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/** The browser's clock may be a little ahead of the server's. */
const CLOCK_MARGIN_MS = 2 * 60_000;

/** Who asks for the copy, when and why (HU-28, criteria 2 and 3). */
const copyFields = {
  requester: z.enum(CopyRequester, 'REQUIRED'),
  askedAt: z.iso
    .datetime({ offset: true, error: 'REQUIRED' })
    .transform((iso) => new Date(iso))
    // A half-typed year ("0026") is a valid date for the browser.
    .refine((at) => at.getTime() >= Date.UTC(2000, 0, 1), 'INVALID')
    .refine((at) => at.getTime() <= Date.now() + CLOCK_MARGIN_MS, 'FUTURE'),
  reason: shortText,
};

/** Body of POST /clinical-records/:id/copy-requests (HU-28). */
export const copyRequestSchema = z.object(copyFields);
export type CopyRequestInput = z.infer<typeof copyRequestSchema>;

/** Body of POST /patients/:id/copies (HU-29). */
export const issueCopySchema = z
  .object({
    ...copyFields,
    /** The pending request they had on screen; null if there was none. */
    copyRequestId: z.uuid('INVALID').nullable(),
    /** "Vi la autorización escrita del paciente". */
    authorizationSeen: z.boolean('INVALID').default(false),
    password,
  })
  .refine((c) => c.requester !== 'OTHER' || c.authorizationSeen, {
    path: ['authorizationSeen'],
    error: 'REQUIRED',
  });
export type IssueCopyInput = z.infer<typeof issueCopySchema>;
