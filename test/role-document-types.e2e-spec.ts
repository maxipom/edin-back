import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { RoleDetail, RoleSummary } from '../src/roles/roles.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Uses its own users
// (e2e-docs-*@edin.test) and a role of its own, so the base roles keep
// their documents for the other files that run in parallel.
const DIRECTOR = 'e2e-docs-director@edin.test';

describe('Roles · required documents (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let director: string;
  let roleId: string;

  const call = (method: 'get' | 'put', path: string) =>
    request(app.getHttpServer())[method](path).set('Cookie', director);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    const stamp = Date.now();
    const role = await prisma.role.create({
      data: {
        name: `E2e Documentos ${stamp}`,
        nameKey: `e2e documentos ${stamp}`,
        priority: 1000,
      },
    });
    roleId = role.id;
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    director = await login(app, DIRECTOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('the base roles come with their documents (Terapeuta: 5)', async () => {
    const list = await call('get', '/roles').expect(200);
    const therapist = (list.body as RoleSummary[]).find(
      (r) => r.name === 'Terapeuta',
    );
    expect(therapist?.requiredDocumentCount).toBe(5);
  });

  it('lists every professional type with its signers and expiry, none checked for a new role', async () => {
    const res = await call('get', `/roles/${roleId}`).expect(200);
    const role = res.body as RoleDetail;
    expect(role.requiredDocumentCount).toBe(0);
    // Only the system ones: other files add types of their own (HU-53).
    const system = role.documentTypes.filter((d) => d.isSystem);
    expect(system.map((d) => d.name)).toEqual([
      'Acuerdo de trabajo',
      'Título profesional',
      'Matrícula',
      'Constancia de ARCA',
      'Seguro de mala praxis',
      'Apto psicofísico',
      'Certificado de vacunación',
    ]);
    expect(system[0]).toMatchObject({
      signers: ['MEMBER', 'DIRECTION'],
      expires: false,
      required: false,
    });
    expect(system[3]).toMatchObject({ signers: [], expires: true });
  });

  it('saves the checked documents and logs before and after', async () => {
    const before = (await call('get', `/roles/${roleId}`)).body as RoleDetail;
    const [agreement, degree] = before.documentTypes;
    const saved = await call('put', `/roles/${roleId}/document-types`)
      .send({ documentTypeIds: [agreement!.id, degree!.id, degree!.id] })
      .expect(200);
    const role = saved.body as RoleDetail;
    expect(role.requiredDocumentCount).toBe(2);
    expect(
      role.documentTypes.filter((d) => d.required).map((d) => d.name),
    ).toEqual(['Acuerdo de trabajo', 'Título profesional']);

    // No checkbox is valid too.
    await call('put', `/roles/${roleId}/document-types`)
      .send({ documentTypeIds: [] })
      .expect(200);

    const logs = await prisma.activityLog.findMany({
      where: { action: 'role_document_types_updated', entityId: roleId },
      orderBy: { occurredAt: 'asc' },
    });
    expect(logs.map((l) => JSON.parse(l.details!))).toEqual([
      {
        before: { documentTypes: [] },
        after: { documentTypes: ['Acuerdo de trabajo', 'Título profesional'] },
      },
      {
        before: {
          documentTypes: ['Acuerdo de trabajo', 'Título profesional'],
        },
        after: { documentTypes: [] },
      },
    ]);
  });

  it('rejects ids that are not document types', async () => {
    const res = await call('put', `/roles/${roleId}/document-types`)
      .send({ documentTypeIds: [roleId] })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION');
    await call('put', `/roles/${roleId}/document-types`)
      .send({ documentTypeIds: ['not-a-uuid'] })
      .expect(400);
  });
});
