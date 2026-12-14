import { z } from 'zod';
import { permissionCodeOf } from '../auth/permissions.js';
import type { PermissionCode } from '../generated/prisma/client.js';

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

/**
 * Body of PUT /roles/:id/permissions (HU-11): the whole set of permissions
 * the role keeps, as API codes ("team.view"). Unknown codes → INVALID.
 */
export const rolePermissionsSchema = z.object({
  permissions: z
    .array(z.string(), { error: 'INVALID' })
    .max(50, 'INVALID')
    .transform((list, ctx) => {
      const codes = new Set<PermissionCode>();
      for (const p of list) {
        const code = permissionCodeOf(p);
        if (!code) {
          ctx.addIssue({ code: 'custom', message: 'INVALID' });
          return z.NEVER;
        }
        codes.add(code);
      }
      return [...codes];
    }),
});

export type RolePermissionsInput = z.infer<typeof rolePermissionsSchema>;

/** Body of PUT /roles/:id/document-types (HU-12). Empty list is valid. */
export const roleDocumentTypesSchema = z.object({
  documentTypeIds: z
    .array(z.uuid({ error: 'INVALID' }), { error: 'INVALID' })
    .max(100, 'INVALID'),
});

export type RoleDocumentTypesInput = z.infer<typeof roleDocumentTypesSchema>;

export { fieldValidationPipe } from '../common/field-validation.pipe.js';
