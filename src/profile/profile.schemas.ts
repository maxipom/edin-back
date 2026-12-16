import { z } from 'zod';
import { chosenNameFields } from '../common/person-name.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/** Body of PATCH /profile (HU-55, criteria 2 and 5): only these two fields. */
export const updateProfileSchema = z.object(chosenNameFields);

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
