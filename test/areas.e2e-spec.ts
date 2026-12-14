import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { AreaSummary } from '../src/areas/areas.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users
// (e2e-areas-*@edin.test) and areas named "E2e …" with a timestamp, so runs
// don't collide (areas are never deleted).
const DIRECTOR = 'e2e-areas-director@edin.test';
const COORDINATOR = 'e2e-areas-coordinator@edin.test';
const MEMBER = 'e2e-areas-member@edin.test';

describe('Areas · manage areas (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let director: string;
  let coordinator: string;
  let counter = 0;
  const uniqueName = (base: string) => `${base} ${Date.now()}-${counter++}`;

  const call = (
    method: 'get' | 'post' | 'patch',
    path: string,
    cookie = director,
  ) => request(app.getHttpServer())[method](path).set('Cookie', cookie);

  const create = async (name: string) =>
    (await call('post', '/areas').send({ name }).expect(201))
      .body as AreaSummary;

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    await prepareMember(prisma, COORDINATOR, ['Coordinación']);
    director = await login(app, DIRECTOR);
    coordinator = await login(app, COORDINATOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('brings the initial areas with their people (criteria 2 and 3)', async () => {
    const res = await call('get', '/areas/summary').expect(200);
    const names = (res.body as AreaSummary[]).map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'Neurocognitiva',
        'Orientación familiar',
        'Psicología',
        'Psicopedagogía',
      ]),
    );
    expect((res.body as AreaSummary[])[0]).toMatchObject({
      memberCount: expect.any(Number) as number,
      patientCount: null,
    });
  });

  it('only who manages roles gets in', async () => {
    await call('get', '/areas/summary', coordinator).expect(403);
    await call('post', '/areas', coordinator).send({ name: 'X' }).expect(403);
  });

  it('creates and renames, rejecting repeated names ignoring case and accents (criteria 5, 6 and 10)', async () => {
    const name = uniqueName('E2e Fonoaudiología');
    const area = await create(name);
    expect(area).toMatchObject({ name, memberCount: 0 });

    const repeated = await call('post', '/areas')
      .send({ name: name.toUpperCase().replace('Í', 'I') })
      .expect(409);
    expect(repeated.body.fields).toEqual({ name: 'TAKEN' });
    const empty = await call('post', '/areas').send({ name: ' ' }).expect(400);
    expect(empty.body.fields).toEqual({ name: 'REQUIRED' });

    const renamed = `${name} bis`;
    const res = await call('patch', `/areas/${area.id}`)
      .send({ name: renamed })
      .expect(200);
    expect(res.body.name).toBe(renamed);

    const log = await prisma.activityLog.findMany({
      where: { entityId: area.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(log.map((l) => l.action)).toEqual(['area_created', 'area_renamed']);
    expect(JSON.parse(log[1]!.details!)).toEqual({
      before: { name },
      after: { name: renamed },
    });
  });

  it('an area in use cannot be deactivated; an unused one can (criteria 7 and 8)', async () => {
    const area = await create(uniqueName('E2e Terapia ocupacional'));
    const { id: userId } = await prepareMember(prisma, MEMBER, ['Terapeuta']);
    await prisma.userArea.create({ data: { userId, areaId: area.id } });

    const blocked = await call('post', `/areas/${area.id}/deactivate`).expect(
      409,
    );
    expect(blocked.body).toMatchObject({ code: 'AREA_IN_USE', count: 1 });

    await prisma.userArea.deleteMany({ where: { userId, areaId: area.id } });
    await call('post', `/areas/${area.id}/deactivate`).expect(204);
    const after = await call('get', '/areas/summary').expect(200);
    expect((after.body as AreaSummary[]).some((a) => a.id === area.id)).toBe(
      false,
    );
    await call('post', `/areas/${area.id}/deactivate`).expect(404);
  });
});
