import {
  BadRequestException,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { z } from 'zod';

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

export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

/**
 * Validation pipe whose 400 lists the failing fields with their code:
 * { code: "VALIDATION", fields: { email: "INVALID_EMAIL", roleIds: "REQUIRED" } }
 * so the front end can show each message next to its field.
 */
export const fieldValidationPipe = new StandardSchemaValidationPipe({
  exceptionFactory: (issues) => {
    const fields: Record<string, string> = {};
    for (const issue of issues) {
      const first = issue.path?.[0];
      const key =
        typeof first === 'object' && first !== null ? first.key : first;
      const name = key === undefined ? '_' : String(key);
      fields[name] ??= issue.message;
    }
    return new BadRequestException({
      statusCode: 400,
      code: 'VALIDATION',
      fields,
    });
  },
});
