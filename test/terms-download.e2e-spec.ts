import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { AcceptedTerms } from '../src/terms/terms.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own user:
// e2e-terms-download@edin.test (prepareMember accepts the terms in force).
const MEMBER = 'e2e-terms-download@edin.test';

describe('Terms · see and download the accepted terms (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let cookie: string;
  let personId: string;

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    await prepareMember(prisma, MEMBER, ['Terapeuta'], {
      firstName: 'Ana',
      lastName: 'Gómez',
    });
    ({ personId } = await prisma.user.findUniqueOrThrow({
      where: { email: MEMBER },
    }));
    cookie = await login(app, MEMBER);
  });

  afterAll(async () => {
    await app.close();
  });

  it('lists the versions I accepted, with their text (criteria 2 to 4)', async () => {
    const res = await request(app.getHttpServer())
      .get('/terms/accepted')
      .set('Cookie', cookie)
      .expect(200);
    const accepted = res.body as AcceptedTerms[];
    expect(accepted.length).toBeGreaterThanOrEqual(1);
    expect(accepted[0]).toMatchObject({
      title: 'Términos de uso y firma electrónica',
      version: expect.any(String) as string,
      text: expect.any(String) as string,
      acceptedAt: expect.any(String) as string,
    });
  });

  it('downloads the PDF of an accepted version and logs it (criteria 5 and 7)', async () => {
    const [current] = (
      await request(app.getHttpServer())
        .get('/terms/accepted')
        .set('Cookie', cookie)
        .expect(200)
    ).body as AcceptedTerms[];
    const res = await request(app.getHttpServer())
      .get(`/terms/accepted/${encodeURIComponent(current!.version)}/pdf`)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('attachment;');
    const pdf = (res.body as Buffer).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('Ana G\xf3mez');

    const log = await prisma.activityLog.findFirst({
      where: { actorId: personId, action: 'terms_downloaded' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(log?.details).toBe(`version ${current!.version}`);
  });

  it('a version I did not accept is not found', async () => {
    await request(app.getHttpServer())
      .get('/terms/accepted/no-such-version/pdf')
      .set('Cookie', cookie)
      .expect(404);
  });
});
