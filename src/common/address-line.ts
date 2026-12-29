/** "Av. San Martín 2210, Quilmes, Buenos Aires"; null if there's nothing. */
export function addressLine(person: {
  address: string | null;
  city: string | null;
  province: string | null;
}): string | null {
  // "CABA" is both the city and the province.
  const parts = new Set([person.address, person.city, person.province]);
  return [...parts].filter(Boolean).join(', ') || null;
}
