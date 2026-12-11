import type { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Accepts the terms in force for a test user, as their first login would
 * (HU-03). Without it, the backend answers 403 TERMS_PENDING.
 */
export async function acceptCurrentTerms(
  prisma: PrismaService,
  userId: string,
): Promise<void> {
  const terms = await currentTerms(prisma);
  await prisma.termsAcceptance.createMany({
    data: { userId, termsVersionId: terms.id },
    skipDuplicates: true,
  });
}

/** The version in force: the newest one already published (like TermsService). */
export function currentTerms(prisma: PrismaService) {
  return prisma.termsVersion.findFirstOrThrow({
    where: { publishedAt: { lte: new Date() } },
    orderBy: { publishedAt: 'desc' },
  });
}
