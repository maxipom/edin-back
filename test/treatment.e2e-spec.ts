import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { Signer } from '../prisma/clinical-fixtures.js';
import type { DiagnosisEntry } from '../src/clinical-records/treatment.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { as, newRecord, prepareTherapist } from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-treat-*@edin.test; every test creates its own patient and record.
const THERAPIST = 'e2e-treat-therapist@edin.test';
const OTHER = 'e2e-treat-other@edin.test';
const DIRECTOR = 'e2e-treat-director@edin.test';

describe('Tratamiento (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let therapist: ReturnType<typeof as>;
  let other: ReturnType<typeof as>;
  let director: ReturnType<typeof as>;

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    ana = await prepareTherapist(prisma, THERAPIST, 'Ana', '12.345');
    await prepareTherapist(prisma, OTHER, 'Bruno', '54.321');
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    therapist = as(app, await login(app, THERAPIST));
    other = as(app, await login(app, OTHER));
    director = as(app, await login(app, DIRECTOR));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('HU-60 · Diagnóstico', () => {
    it('records, updates and keeps the history with author and license (criteria 2 to 5)', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}`;
      const first = { status: 'PRESUMPTIVE', text: 'Ansiedad a confirmar' };
      await therapist.post(`${path}/diagnoses`, first).expect(204);
      let page = await therapist.get(path).expect(200);
      expect(page.body).toMatchObject({
        diagnosis: first,
        diagnosisCount: 1,
        canRecordDiagnosis: true,
      });
      const same = await therapist
        .post(`${path}/diagnoses`, { ...first, text: ` ${first.text} ` })
        .expect(400);
      expect(same.body).toMatchObject({ fields: { text: 'UNCHANGED' } });
      await therapist
        .post(`${path}/diagnoses`, { ...first, status: 'DEFINITIVE' })
        .expect(204);
      page = await therapist.get(path).expect(200);
      expect(page.body).toMatchObject({
        diagnosis: { ...first, status: 'DEFINITIVE' },
        diagnosisCount: 2,
      });

      const history = (await director.get(`${path}/diagnoses`).expect(200))
        .body as DiagnosisEntry[];
      expect(history.map((d) => d.status)).toEqual([
        'DEFINITIVE',
        'PRESUMPTIVE',
      ]);
      expect(history[1]).toMatchObject({
        text: first.text,
        recordedByName: 'Ana Prueba',
        licenseNumber: '12.345',
      });
      const logs = await prisma.activityLog.findMany({
        where: { clinicalRecordId: record.id, action: 'diagnosis_recorded' },
      });
      expect(logs).toHaveLength(2);
      expect(JSON.stringify(logs)).not.toContain('Ansiedad');
    });

    it('needs the status and a text of up to 300 characters (criterion 2)', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}/diagnoses`;
      const empty = await therapist.post(path, { text: ' ' }).expect(400);
      expect(empty.body).toMatchObject({
        fields: { status: 'REQUIRED', text: 'REQUIRED' },
      });
      const long = await therapist
        .post(path, { status: 'DEFINITIVE', text: 'x'.repeat(301) })
        .expect(400);
      expect(long.body).toMatchObject({ fields: { text: 'TOO_LONG' } });
    });

    it('only the treating therapist, only while open (criterion 1)', async () => {
      const body = { status: 'DEFINITIVE', text: 'Ansiedad' };
      const open = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${open.id}`;
      await other.post(`${path}/diagnoses`, body).expect(403);
      await other.get(`${path}/diagnoses`).expect(403);
      await director.post(`${path}/diagnoses`, body).expect(403);
      const page = await director.get(path).expect(200);
      expect(page.body).toMatchObject({ canRecordDiagnosis: false });
      const closed = await newRecord(prisma, ana.userId, {
        closed: { on: '2026-09-30', reason: 'Alta' },
      });
      const res = await therapist
        .post(`/clinical-records/${closed.id}/diagnoses`, body)
        .expect(409);
      expect(res.body).toMatchObject({ code: 'RECORD_CLOSED' });
    });
  });

  const draftIn = (path: string) =>
    therapist
      .post(`${path}/drafts`, {
        format: 'FREE_TEXT',
        modality: 'IN_PERSON',
        texts: ['Sin firmar'],
      })
      .expect(201);

  describe('HU-23 · Cerrar tratamiento', () => {
    it('the therapist closes on their own, with a reason (criteria 1 to 4 and 6)', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}`;
      const empty = await therapist
        .post(`${path}/close`, { reason: '  ' })
        .expect(400);
      expect(empty.body).toMatchObject({ fields: { reason: 'REQUIRED' } });
      await therapist
        .post(`${path}/close`, { reason: ' Alta acordada ' })
        .expect(204);
      const page = await therapist.get(path).expect(200);
      expect(page.body).toMatchObject({
        closure: { reason: 'Alta acordada', closedByName: 'Ana Prueba' },
        canClose: false,
        canRecordDiagnosis: false,
        canAddNote: false,
        suggestedFormat: null,
      });
      expect((page.body as { closedAt: string }).closedAt).toBeTruthy();
      const again = await therapist
        .post(`${path}/close`, { reason: 'Otra vez' })
        .expect(409);
      expect(again.body).toMatchObject({ code: 'ALREADY_CLOSED' });
      const logs = await prisma.activityLog.findMany({
        where: {
          clinicalRecordId: record.id,
          action: 'clinical_record_closed',
        },
      });
      expect(logs).toHaveLength(1);
      expect(JSON.stringify(logs)).not.toContain('Alta');
    });

    it('an unsigned evolution stops the therapist, and only warns Dirección (criterion 5)', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}`;
      await draftIn(path);
      const res = await therapist
        .post(`${path}/close`, { reason: 'Alta' })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'DRAFT_PENDING' });
      const check = await director.get(`${path}/close-check`).expect(200);
      expect(check.body).toEqual({ hasDraft: true });
      await director.post(`${path}/close`, { reason: 'Alta' }).expect(204);
      const page = await therapist.get(path).expect(200);
      expect(page.body).toMatchObject({ draft: null });
    });

    it('closing while a draft is being saved: one of the two waits', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}`;
      const [closing, draft] = await Promise.all([
        therapist.post(`${path}/close`, { reason: 'Alta' }),
        therapist.post(`${path}/drafts`, {
          format: 'FREE_TEXT',
          modality: 'IN_PERSON',
          texts: ['Algo'],
        }),
      ]);
      expect([
        [204, 409],
        [409, 201],
      ]).toContainEqual([closing.status, draft.status]);
    });

    it('nobody else closes it', async () => {
      const record = await newRecord(prisma, ana.userId);
      const path = `/clinical-records/${record.id}`;
      await other.post(`${path}/close`, { reason: 'Alta' }).expect(403);
      await other.get(`${path}/close-check`).expect(403);
    });
  });
});
