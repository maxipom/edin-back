import { z } from 'zod';
import {
  password,
  shortText,
} from '../clinical-records/clinical-records.schemas.js';
import { CopyRequester } from '../generated/prisma/enums.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/** Who asks for the copy and why (HU-28, criteria 2 and 3). */
const copyFields = {
  requester: z.enum(CopyRequester, 'REQUIRED'),
  reason: shortText,
};

/** Body of POST /clinical-records/:id/copy-requests (HU-28). */
export const copyRequestSchema = z.object(copyFields);
export type CopyRequestInput = z.infer<typeof copyRequestSchema>;

/** Body of POST /clinical-records/:id/copies (HU-29). */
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
