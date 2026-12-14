import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { RoleSummary } from '../src/roles/roles.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Uses its own users
// (e2e-roles-*@edin.test) and roles named "E2e …", with a timestamp so
// runs don't collide (roles are never deleted).
const DIRECTOR = 'e2e-roles-director@edin.test';
const COORDINATOR = 'e2e-roles-coordinator@edin.test';

describe('Roles · manage roles (e2e)', () => {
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

  it('brings the base roles, Dirección first (criteria 2 and 3)', async () => {
    const res = await call('get', '/roles').expect(200);
    const names = (res.body as RoleSummary[]).map((r) => r.name);
    expect(names.slice(0, 5)).toEqual([
      'Dirección',
      'Coordinación',
      'Terapeuta',
      'Admisión',
      'Secretaría',
    ]);
    const direction = (res.body as RoleSummary[])[0]!;
    expect(direction.isDirection).toBe(true);
    expect(direction.memberCount).toBeGreaterThanOrEqual(1);
  });

  it('only who manages roles gets in (criterion 1)', async () => {
    await call('get', '/roles', coordinator).expect(403);
  });

  it('creates a role and rejects a repeated name, ignoring case and accents (criterion 4)', async () => {
    const name = uniqueName('E2e Acompañante');
    const created = await call('post', '/roles')
      .send({ name: ` ${name} `, description: '' })
      .expect(201);
    expect(created.body).toMatchObject({
      name,
      description: null,
      memberCount: 0,
      isDirection: false,
    });

    const repeated = await call('post', '/roles')
      .send({ name: name.toUpperCase().replace('Ñ', 'N') })
      .expect(409);
    expect(repeated.body.fields).toEqual({ name: 'TAKEN' });

    const empty = await call('post', '/roles').send({ name: '  ' }).expect(400);
    expect(empty.body.fields).toEqual({ name: 'REQUIRED' });

    const log = await prisma.activityLog.findFirst({
      where: { action: 'role_created', entityId: created.body.id },
    });
    expect(log).not.toBeNull();
  });

  it('edits a role and logs before and after (criteria 6 and 11)', async () => {
    const created = await call('post', '/roles')
      .send({ name: uniqueName('E2e Editar') })
      .expect(201);
    const name = uniqueName('E2e Editado');
    const res = await call('patch', `/roles/${created.body.id}`)
      .send({ name, description: 'Nueva descripción' })
      .expect(200);
    expect(res.body).toMatchObject({ name, description: 'Nueva descripción' });
    const log = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'role_updated', entityId: created.body.id },
    });
    expect(JSON.parse(log.details!)).toMatchObject({
      after: { name, description: 'Nueva descripción' },
    });
  });

  it('a role with people cannot be deactivated (criterion 7)', async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: 'Coordinación' },
    });
    const res = await call('post', `/roles/${role.id}/deactivate`).expect(409);
    expect(res.body.code).toBe('ROLE_IN_USE');
    expect(res.body.memberCount).toBeGreaterThanOrEqual(1);
  });

  it('Dirección cannot be deactivated (criterion 9)', async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { key: 'DIRECTION' },
    });
    const res = await call('post', `/roles/${role.id}/deactivate`).expect(409);
    expect(res.body.code).toBe('ROLE_LOCKED');
  });

  it('a role without people is deactivated and disappears (criterion 8)', async () => {
    const created = await call('post', '/roles')
      .send({ name: uniqueName('E2e Baja') })
      .expect(201);
    await call('post', `/roles/${created.body.id}/deactivate`).expect(204);
    await call('get', `/roles/${created.body.id}`).expect(404);
    const list = await call('get', '/roles').expect(200);
    expect(
      (list.body as RoleSummary[]).some((r) => r.id === created.body.id),
    ).toBe(false);
  });
});
