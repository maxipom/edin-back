import { z } from 'zod';

/**
 * The first name EDIN uses for a person: the chosen one if they have it
 * (HU-56, criterion 1). With the last name it makes the "nombre que se
 * muestra" of every screen, notice and email greeting. The legal name
 * (first + last) is only for signatures, the authentication record and the
 * clinical record PDF (criterion 5).
 */
export function shownFirstName(person: {
  firstName: string;
  preferredName: string | null;
}): string {
  return person.preferredName ?? person.firstName;
}

/** Empty or only spaces means "not set" (HU-55, criterion 5). */
const optionalText = (max: number) =>
  z
    .string({ error: 'INVALID' })
    .trim()
    .max(max, 'TOO_LONG')
    .nullable()
    .transform((v) => (v ? v : null));

/**
 * "Nombre elegido" (up to 40) and "Pronombres" (HU-55, criterion 2). The
 * pronouns are free text: "Ella", "Él", "Elle" or what the person wrote
 * with "Otros" (up to 20; the fixed options are shorter).
 */
export const chosenNameFields = {
  preferredName: optionalText(40),
  pronouns: optionalText(20),
};
