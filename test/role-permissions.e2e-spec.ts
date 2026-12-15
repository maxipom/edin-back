import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PERMISSIONS } from '../src/auth/permissions.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Uses its own users
// (e2e-perms-*@edin.test) and a role of its own, so the base roles that
// other files use in parallel keep their permissions.
const DIRECTOR = 'e2e-perms-director@edin.test';
const MEMBER = 'e2e-perms-member@edin.test';

describe('Roles · assign permissions to roles (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let director: string;
  let roleId: string;

  const call = (method: 'get' | 'put', path: string, cookie = director) =>
    request(app.getHttpServer())[method](path).set('Cookie', cookie);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    const role = await prisma.role.create({
      data: {
        name: `E2e Permisos ${Date.now()}`,
        nameKey: `e2e permisos ${Date.now()}`,
        priority: 1000,
      },
    });
    roleId = role.id;
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    await prepareMember(prisma, MEMBER, [role.name]);
    director = await login(app, DIRECTOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a new role starts without permissions and its home is "/"', async () => {
    const role = await call('get', `/roles/${roleId}`).expect(200);
    expect(role.body.permissions).toEqual([]);
    expect(role.body.lockedPermissions).toEqual([]);

    const member = await login(app, MEMBER);
    const me = await call('get', '/auth/me', member).expect(200);
    expect(me.body.user.permissions).toEqual([]);
    expect(me.body.user.homePath).toBe('/');
    await call('get', '/team/members', member).expect(403);
  });

  it('saving applies on the next request of whoever has the role (criteria 3 and 4)', async () => {
    const member = await login(app, MEMBER);
    const saved = await call('put', `/roles/${roleId}/permissions`)
      .send({ permissions: ['team.view', 'documents.own', 'team.view'] })
      .expect(200);
    expect(saved.body.permissions).toEqual(['documents.own', 'team.view']);

    // Same session, no new login.
    const me = await call('get', '/auth/me', member).expect(200);
    expect(me.body.user.permissions).toEqual(['documents.own', 'team.view']);
    expect(me.body.user.homePath).toBe('/team');
    await call('get', '/team/members', member).expect(200);

    const log = await prisma.activityLog.findFirst({
      where: { action: 'role_permissions_updated', entityId: roleId },
      orderBy: { occurredAt: 'asc' },
    });
    expect(JSON.parse(log!.details!)).toEqual({
      before: { permissions: [] },
      after: { permissions: ['documents.own', 'team.view'] },
    });

    // Unchecking takes it away again.
    await call('put', `/roles/${roleId}/permissions`)
      .send({ permissions: ['documents.own'] })
      .expect(200);
    await call('get', '/team/members', member).expect(403);
  });

  it('rejects unknown permissions', async () => {
    const res = await call('put', `/roles/${roleId}/permissions`)
      .send({ permissions: ['team.view', 'everything'] })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION');
    await call('put', `/roles/${roleId}/permissions`)
      .send({ permissions: 'team.view' })
      .expect(400);
  });

  it('Dirección always keeps the team and roles permissions (criterion 5)', async () => {
    const direction = await prisma.role.findUniqueOrThrow({
      where: { key: 'DIRECTION' },
    });
    const all = Object.values(PERMISSIONS);
    const res = await call('put', `/roles/${direction.id}/permissions`)
      .send({
        permissions: all.filter(
          (p) => !['team.view', 'team.manage', 'roles.manage'].includes(p),
        ),
      })
      .expect(200);
    expect(res.body.permissions).toEqual([...all].sort());
    expect(res.body.lockedPermissions).toEqual([
      'team.view',
      'team.manage',
      'roles.manage',
    ]);
  });

  it('only who manages roles can change permissions (criterion 1)', async () => {
    const member = await login(app, MEMBER);
    await call('put', `/roles/${roleId}/permissions`, member)
      .send({ permissions: ['roles.manage'] })
      .expect(403);
  });
});
