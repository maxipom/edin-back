import { shownFirstName } from '../common/person-name.js';

/**
 * "Nombre que se muestra" (HU-56): the chosen first name and the last name,
 * without a professional title. Signatures don't use this: they keep the
 * legal name copied when signing.
 */
export function shownName(person: {
  firstName: string;
  lastName: string;
  preferredName: string | null;
}): string {
  return `${shownFirstName(person)} ${person.lastName}`;
}
