import type { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Accepts the terms in force for a test user, as their first login would
 * (HU-03). Without it, the backend answers 403 TERMS_PENDING.
 */
export async function acceptCurrentTerms(
  prisma: PrismaService,
  userId: string,
): Promise<void> {
  const terms = await prisma.termsVersion.findFirstOrThrow({
    orderBy: { publishedAt: 'desc' },
  });
  await prisma.termsAcceptance.createMany({
    data: { userId, termsVersionId: terms.id },
    skipDuplicates: true,
  });
}
