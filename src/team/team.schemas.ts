import { z } from 'zod';
import { chosenNameFields } from '../common/person-name.js';

/**
 * Body of POST /team/invitations (HU-02, criteria 1 and 5).
 * Error messages are CODES, not texts: the front end picks the Spanish text
 * for each field (they live in Penpot).
 */
export const inviteMemberSchema = z.object({
  firstName: z
    .string({ error: 'REQUIRED' })
    .trim()
    .min(1, 'REQUIRED')
    .max(100, 'TOO_LONG'),
  lastName: z
    .string({ error: 'REQUIRED' })
    .trim()
    .min(1, 'REQUIRED')
    .max(100, 'TOO_LONG'),
  email: z
    .string({ error: 'INVALID_EMAIL' })
    .trim()
    .toLowerCase()
    .pipe(z.email('INVALID_EMAIL').max(254, 'INVALID_EMAIL')),
  roleIds: z
    .array(z.uuid('INVALID'), { error: 'REQUIRED' })
    .min(1, 'REQUIRED')
    .max(20, 'INVALID'),
  areaIds: z
    .array(z.uuid('INVALID'), { error: 'INVALID' })
    .max(20, 'INVALID')
    .default([]),
});

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

/**
 * Body of PATCH /team/members/:userId (HU-07, criterion 2): the same fields
 * and rules as inviting, plus chosen name and pronouns (HU-55). The email
 * only changes for pending invitations.
 */
export const updateMemberSchema = inviteMemberSchema.extend({
  // HU-55, criterion 9: optional, so a client that doesn't send them keeps
  // what the person set.
  preferredName: chosenNameFields.preferredName.optional(),
  pronouns: chosenNameFields.pronouns.optional(),
});

export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
