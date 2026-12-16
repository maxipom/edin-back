import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { DocumentTypeView } from '../src/document-types/document-types.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { RoleDetail } from '../src/roles/roles.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Uses its own users
// (e2e-doctypes-*@edin.test), a role of its own and names with a stamp,
// so other files running in parallel aren't affected.
const DIRECTOR = 'e2e-doctypes-director@edin.test';
const MEMBER = 'e2e-doctypes-member@edin.test';

describe('Document types · add (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let director: string;
  let roleId: string;
  let roleName: string;
  const stamp = Date.now();
  const name = `Curso E2e ${stamp}`;

  const call = (method: 'get' | 'post' | 'patch' | 'put', path: string) =>
    request(app.getHttpServer())[method](path).set('Cookie', director);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    roleName = `E2e Tipos ${stamp}`;
    const role = await prisma.role.create({
      data: { name: roleName, nameKey: roleName.toLowerCase(), priority: 1001 },
    });
    roleId = role.id;
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    await prepareMember(prisma, MEMBER, [roleName]);
    director = await login(app, DIRECTOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('adds a type last in every role, unchecked, and logs it', async () => {
    const res = await call('post', '/document-types')
      .send({ name: `  ${name} `, signers: ['MEMBER'], expires: true })
      .expect(201);
    const created = res.body as DocumentTypeView;
    expect(created).toMatchObject({
      name,
      signers: ['MEMBER'],
      expires: true,
      isSystem: false,
    });

    const role = (await call('get', `/roles/${roleId}`)).body as RoleDetail;
    const row = role.documentTypes.find((d) => d.id === created.id);
    expect(row).toMatchObject({ required: false, isSystem: false });
    expect(
      role.documentTypes.find((d) => d.name === 'Matrícula')?.isSystem,
    ).toBe(true);

    const log = await prisma.activityLog.findFirst({
      where: { action: 'document_type_created', entityId: created.id },
    });
    expect(JSON.parse(log!.details!)).toEqual({
      after: { name, signers: ['MEMBER'], expires: true },
    });
  });

  it('rejects an empty name and a repeated one, ignoring case and accents', async () => {
    const empty = await call('post', '/document-types')
      .send({ name: '   ', signers: [], expires: false })
      .expect(400);
    expect(empty.body.fields).toEqual({ name: 'REQUIRED' });

    const taken = await call('post', '/document-types')
      .send({ name: 'MATRICULA', signers: [], expires: false })
      .expect(409);
    expect(taken.body.fields).toEqual({ name: 'TAKEN' });

    await call('post', '/document-types')
      .send({ name: 'x'.repeat(81), signers: [], expires: false })
      .expect(400);
  });

  it('needs "Gestionar roles y permisos"', async () => {
    const member = await login(app, MEMBER);
    await request(app.getHttpServer())
      .post('/document-types')
      .set('Cookie', member)
      .send({ name: 'Nada', signers: [], expires: false })
      .expect(403);
  });
});
