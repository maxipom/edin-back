import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { MemberDetail } from '../src/team/member.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-page-*@edin.test.
const DIRECTOR = 'e2e-page-director@edin.test';
const THERAPIST = 'e2e-page-therapist@edin.test';
const SECRETARY = 'e2e-page-secretary@edin.test';

describe('Team · member page (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let director: string;
  let therapistId: string;
  let secretaryId: string;
  let directorId: string;

  const get = (path: string, cookie = director) =>
    request(app.getHttpServer()).get(path).set('Cookie', cookie);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    ({ id: directorId } = await prepareMember(prisma, DIRECTOR, ['Dirección']));
    ({ id: therapistId } = await prepareMember(
      prisma,
      THERAPIST,
      ['Terapeuta'],
      {
        firstName: 'Ana',
        lastName: 'Gómez',
      },
    ));
    ({ id: secretaryId } = await prepareMember(
      prisma,
      SECRETARY,
      ['Secretaría'],
      {
        status: 'DISABLED',
      },
    ));
    director = await login(app, DIRECTOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a therapist: patients section, file from the role and pending items (criteria 2, 4, 5, 7)', async () => {
    const res = await get(`/team/members/${therapistId}`).expect(200);
    const member = res.body as MemberDetail;
    expect(member).toMatchObject({
      firstName: 'Ana',
      lastName: 'Gómez',
      email: THERAPIST,
      status: 'ACTIVE',
      roles: ['Terapeuta'],
      disabledAt: null,
      isSelf: false,
      treatsPatients: true,
      patients: { inTreatment: [], closed: [] },
    });
    expect(member.file).toHaveLength(5);
    expect(member.file[0]).toMatchObject({
      name: 'Acuerdo de trabajo',
      status: 'MISSING',
    });
    expect(member.pendingDetails).toHaveLength(5);
  });

  it('a disabled member: date, file, no pending items (criterion 8)', async () => {
    const res = await get(`/team/members/${secretaryId}`).expect(200);
    const member = res.body as MemberDetail;
    expect(member.status).toBe('DISABLED');
    expect(member.disabledAt).not.toBeNull();
    expect(member.treatsPatients).toBe(false);
    expect(member.file.map((f) => f.name)).toEqual([
      'Acuerdo de trabajo',
      'Constancia de ARCA',
    ]);
    expect(member.pendingDetails).toEqual([]);
  });

  it('their own page says so', async () => {
    const res = await get(`/team/members/${directorId}`).expect(200);
    expect(res.body.isSelf).toBe(true);
  });

  it('old links: 404; not an id: 400 (criterion 11)', async () => {
    const res = await get(`/team/members/${randomUUID()}`).expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
    await get('/team/members/not-an-id').expect(400);
  });

  it('only who sees the team can open it', async () => {
    const therapist = await login(app, THERAPIST);
    await get(`/team/members/${therapistId}`, therapist).expect(403);
  });
});
