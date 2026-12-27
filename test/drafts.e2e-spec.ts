import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createEvolution, type Signer } from '../prisma/clinical-fixtures.js';
import type { ClinicalRecordPage } from '../src/clinical-records/clinical-records.service.js';
import type {
  EvolutionSheet,
  SavedDraft,
} from '../src/clinical-records/drafts.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-draft-*@edin.test; every test creates its own patient and record.
const THERAPIST = 'e2e-draft-therapist@edin.test';
const OTHER = 'e2e-draft-other@edin.test';
const DIRECTOR = 'e2e-draft-director@edin.test';

const sheet = (first = 'Trabajamos **respiración**', extra: object = {}) => ({
  format: 'INTEGRATIVE',
  modality: 'VIRTUAL',
  sessionDate: daysAgo(1),
  texts: [first, '', '', ''],
  ...extra,
});

describe('HU-25 · Cargar evolución (e2e)', () => {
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
    // Also a therapist: still can't write in someone else's record.
    await prepareMember(prisma, DIRECTOR, ['Dirección', 'Terapeuta']);
    therapist = as(app, await login(app, THERAPIST));
    other = as(app, await login(app, OTHER));
    director = as(app, await login(app, DIRECTOR));
  });

  afterAll(async () => {
    await app.close();
  });

  const newDraft = async (body: object = sheet()) => {
    const record = await newRecord(prisma, ana.userId);
    const path = `/clinical-records/${record.id}`;
    const res = await therapist.post(`${path}/drafts`, body).expect(201);
    return { record, path, draft: res.body as SavedDraft };
  };

  it('an empty sheet: today, Integrativo, Presencial (criteria 2, 4 and 5)', async () => {
    const record = await newRecord(prisma, ana.userId, {
      diagnoses: [{ status: 'DEFINITIVE', text: 'Trastorno de ansiedad' }],
    });
    const path = `/clinical-records/${record.id}`;
    const res = await therapist.get(`${path}/drafts/current`).expect(200);
    expect(res.body).toMatchObject({
      patient: { firstName: 'Lucía', lastName: 'Paredes' },
      area: 'Psicología',
      diagnosis: { status: 'DEFINITIVE', text: 'Trastorno de ansiedad' },
      today: daysAgo(0),
      suggestedFormat: 'INTEGRATIVE',
      suggestedModality: 'IN_PERSON',
      draft: null,
    });
    // Looking at the sheet doesn't create a draft.
    const page = await therapist.get(path).expect(200);
    expect(page.body).toMatchObject({ draft: null });
  });

  it('proposes the format and modality used last (criteria 2 and 5)', async () => {
    const record = await newRecord(prisma, ana.userId);
    await createEvolution(prisma, {
      clinicalRecordId: record.id,
      signer: ana,
      sessionDate: daysAgo(8),
      modality: 'VIRTUAL',
      format: 'FREE_TEXT',
      sections: [['', 'Sesión libre']],
    });
    const res = await therapist
      .get(`/clinical-records/${record.id}/drafts/current`)
      .expect(200);
    expect(res.body).toMatchObject({
      suggestedFormat: 'FREE_TEXT',
      suggestedModality: 'VIRTUAL',
    });
  });

  it('saves, comes back as it was, and only its author sees it (criterion 3)', async () => {
    const { path, draft } = await newDraft();
    expect(draft.version).toBe(1);
    const saved = await therapist
      .patch(`${path}/drafts/${draft.id}`, {
        ...sheet('Cambiado'),
        version: 1,
      })
      .expect(200);
    expect(saved.body).toMatchObject({ id: draft.id, version: 2 });

    const current = await therapist.get(`${path}/drafts/current`).expect(200);
    expect((current.body as EvolutionSheet).draft).toMatchObject({
      id: draft.id,
      version: 2,
      format: 'INTEGRATIVE',
      modality: 'VIRTUAL',
      sessionDate: daysAgo(1),
      texts: ['Cambiado', '', '', ''],
    });

    const mine = (await therapist.get(path).expect(200))
      .body as ClinicalRecordPage;
    expect(mine.draft).toEqual({ id: draft.id, sessionDate: daysAgo(1) });
    expect(mine.evolutionCount).toBe(0);
    const theirs = await director.get(path).expect(200);
    expect(theirs.body).toMatchObject({ draft: null, suggestedFormat: null });
    expect(JSON.stringify(theirs.body)).not.toContain('Cambiado');
  });

  it('a wrong or future date: 400 on the field (criterion 5)', async () => {
    const record = await newRecord(prisma, ana.userId);
    const path = `/clinical-records/${record.id}/drafts`;
    for (const [sessionDate, error] of [
      [daysAgo(-1), 'FUTURE'],
      ['0026-01-01', 'INVALID'],
      ['2026-02-30', 'INVALID'],
    ]) {
      const res = await therapist
        .post(path, sheet('x', { sessionDate }))
        .expect(400);
      expect(res.body).toMatchObject({ fields: { sessionDate: error } });
    }
    // Nothing written: no draft. And 4 sections, no more, no less.
    await therapist.post(path, sheet('   ')).expect(400);
    await therapist.post(path, sheet('x', { texts: ['x'] })).expect(400);
    await therapist
      .post(path, sheet('x'.repeat(50_001)))
      .expect(400)
      .expect((r) => {
        expect(r.body).toMatchObject({ fields: { texts: 'TOO_LONG' } });
      });
  });

  it('two screens: the second save doesn’t overwrite (criterion 13)', async () => {
    const { path, draft } = await newDraft();
    const url = `${path}/drafts/${draft.id}`;
    const first = { ...sheet('Desde la compu'), version: 1 };
    await therapist.patch(url, first).expect(200);
    const res = await therapist
      .patch(url, { ...sheet('Desde el celular'), version: 1 })
      .expect(409);
    expect(res.body).toMatchObject({ code: 'DRAFT_CHANGED' });
    // The same save again (its answer was lost) isn't a conflict.
    const again = await therapist.patch(url, first).expect(200);
    expect(again.body).toMatchObject({ version: 2 });
    const current = await therapist.get(`${path}/drafts/current`).expect(200);
    expect((current.body as EvolutionSheet).draft?.texts[0]).toBe(
      'Desde la compu',
    );
  });

  it('two new drafts at once leave only one (criterion 3)', async () => {
    const record = await newRecord(prisma, ana.userId);
    const path = `/clinical-records/${record.id}/drafts`;
    const results = await Promise.all([
      therapist.post(path, sheet('Uno')),
      therapist.post(path, sheet('Dos')),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect(
      await prisma.evolution.count({ where: { clinicalRecordId: record.id } }),
    ).toBe(1);
  });

  it('changes the template of an empty draft (criterion 2)', async () => {
    const { path, draft } = await newDraft();
    const changed = await therapist
      .patch(`${path}/drafts/${draft.id}`, {
        ...sheet(),
        format: 'FREE_TEXT',
        texts: [''],
        version: 1,
      })
      .expect(200);
    // A new draft: the rows of the other template stay, discarded (ADR-005).
    expect(changed.body).toMatchObject({ version: 1 });
    expect((changed.body as SavedDraft).id).not.toBe(draft.id);
    const res = await therapist.get(`${path}/drafts/current`).expect(200);
    expect(res.body).toMatchObject({
      draft: { format: 'FREE_TEXT', texts: [''] },
    });
  });

  it('discarding hides it for good, keeps the row and logs no text (criterion 3)', async () => {
    const { record, path, draft } = await newDraft(sheet('Texto privado'));
    await therapist.post(`${path}/drafts/${draft.id}/discard`).expect(204);
    await therapist.post(`${path}/drafts/${draft.id}/discard`).expect(204);
    await therapist
      .patch(`${path}/drafts/${draft.id}`, { ...sheet(), version: 1 })
      .expect(409);
    const page = await therapist.get(path).expect(200);
    expect(page.body).toMatchObject({ draft: null });
    const row = await prisma.evolution.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(row.discardedAt).not.toBeNull();
    const logs = await prisma.activityLog.findMany({
      where: {
        clinicalRecordId: record.id,
        action: 'evolution_draft_discarded',
      },
    });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('Texto privado');
    // And they can start another one.
    await therapist.post(`${path}/drafts`, sheet()).expect(201);
  });

  it('nobody but the treating therapist writes, and it’s logged (criterion 1)', async () => {
    const { record, path, draft } = await newDraft();
    for (const who of [other, director]) {
      await who.get(`${path}/drafts/current`).expect(403);
      await who.post(`${path}/drafts`, sheet()).expect(403);
      await who
        .patch(`${path}/drafts/${draft.id}`, { ...sheet(), version: 1 })
        .expect(403);
      await who.post(`${path}/drafts/${draft.id}/discard`).expect(403);
    }
    expect(
      await prisma.activityLog.count({
        where: { clinicalRecordId: record.id, outcome: 'denied' },
      }),
    ).toBe(8);
  });

  it('a closed record takes no more evolutions (criterion 1)', async () => {
    const record = await newRecord(prisma, ana.userId, {
      closed: { on: '2026-09-30', reason: 'Alta' },
    });
    const path = `/clinical-records/${record.id}/drafts`;
    const res = await therapist.post(path, sheet()).expect(409);
    expect(res.body).toMatchObject({ code: 'RECORD_CLOSED' });
    await therapist.get(`${path}/current`).expect(409);
  });
});
