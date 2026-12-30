import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import {
  CONTACT_VALUES,
  createAdmission,
} from '../prisma/admission-fixtures.js';
import { createEvolution, type Signer } from '../prisma/clinical-fixtures.js';
import type { PatientFormPage } from '../src/admissions/patient-form.service.js';
import { ActivityLogService } from '../src/activity-log/activity-log.service.js';
import type {
  ActivityPage,
  ExportedActivity,
} from '../src/patient-activity/patient-activity.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// HU-32. Own users: e2e-act-*; every test creates its own patient.
describe('Registro de actividad del paciente (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let therapist: ReturnType<typeof as>;
  let director: ReturnType<typeof as>;

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    ana = await prepareTherapist(
      prisma,
      'e2e-act-ana@edin.test',
      'Ana',
      '11.111',
    );
    await prepareMember(prisma, 'e2e-act-director@edin.test', ['Dirección']);
    therapist = as(app, await login(app, 'e2e-act-ana@edin.test'));
    director = as(app, await login(app, 'e2e-act-director@edin.test'));
  });
  afterAll(() => app.close());

  const activity = async (patientId: string, query = '') =>
    (await director.get(`/patients/${patientId}/activity${query}`).expect(200))
      .body as ActivityPage;

  /** An event that many minutes ago. */
  const event = (
    r: { id: string; patientId: string },
    minutes: number,
    fields: { action?: string; outcome?: string; entityId?: string } = {},
  ) =>
    prisma.activityLog.create({
      data: {
        actorId: ana.personId,
        actorRole: 'Terapeuta',
        occurredAt: new Date(Date.now() - minutes * 60_000),
        action: 'clinical_record_viewed',
        entity: 'clinical_record',
        entityId: r.id,
        patientId: r.patientId,
        clinicalRecordId: r.id,
        outcome: 'success',
        ...fields,
      },
    });

  it('gathers openings less than half an hour apart', async () => {
    const r = await newRecord(prisma, ana.userId);
    await event(r, 200);
    await event(r, 100);
    await event(r, 80);
    // Reading on joins the visits, without being one.
    await event(r, 60, { action: 'clinical_record_evolutions_viewed' });
    await event(r, 40);
    const page = await activity(r.patientId);
    expect(page.total).toBe(2);
    expect(page.events).toMatchObject([
      {
        action: 'clinical_record_viewed',
        times: 3,
        area: 'Psicología',
        actorName: 'Ana Prueba',
        actorRole: 'Terapeuta',
      },
      { times: 1 },
    ]);
  });

  it('filters by record and by kind; a denied attempt is an access', async () => {
    const r = await newRecord(prisma, ana.userId);
    const evolution = await createEvolution(prisma, {
      clinicalRecordId: r.id,
      signer: ana,
      sessionDate: daysAgo(4),
      modality: 'VIRTUAL',
      sections: [['Objetivos', 'x']],
    });
    await event(r, 50, { action: 'evolution_signed', entityId: evolution.id });
    await event(r, 40, { action: 'clinical_record_closed', outcome: 'denied' });
    await event(r, 30, { action: 'diagnosis_recorded' });
    const kinds = async (kind: string) =>
      (await activity(r.patientId, `?kind=${kind}`)).events.map(
        (e) => `${e.action}${e.denied ? '!' : ''}`,
      );
    expect(await kinds('ACCESS')).toEqual(['clinical_record_closed!']);
    expect(await kinds('RECORDS')).toEqual(['diagnosis_recorded']);
    expect(await kinds('COPIES')).toEqual([]);
    const [signed] = (await activity(r.patientId, '?kind=SIGNATURES')).events;
    expect(signed!.session).toEqual({ date: daysAgo(4), modality: 'VIRTUAL' });
    const page = await activity(r.patientId, `?record=${r.id}`);
    expect(page.total).toBe(3);
    expect(page.records).toEqual([
      { id: r.id, area: 'Psicología', therapistName: 'Ana Prueba' },
    ]);
    const another = await newRecord(prisma, ana.userId);
    expect((await activity(r.patientId, `?record=${another.id}`)).total).toBe(
      0,
    );
  });

  it('pages without repeating what happens meanwhile', async () => {
    const r = await newRecord(prisma, ana.userId);
    for (let i = 0; i < 52; i++) {
      await event(r, 60 + i, { action: 'diagnosis_recorded' });
    }
    const first = await activity(r.patientId);
    expect(first.events).toHaveLength(50);
    await event(r, 0, { action: 'diagnosis_recorded' });
    const second = await activity(
      r.patientId,
      `?page=2&until=${encodeURIComponent(first.until)}`,
    );
    expect(second.total).toBe(52);
    const ids = [...first.events, ...second.events].map((e) => e.id);
    expect(new Set(ids).size).toBe(52);
    expect((await activity(r.patientId, '?page=9')).total).toBe(53);
  });

  it('gathers the saves of a section, as autosave makes them', async () => {
    const r = await newRecord(prisma, ana.userId);
    const saved = (minutes: number, details: string) =>
      prisma.activityLog.create({
        data: {
          actorId: ana.personId,
          occurredAt: new Date(Date.now() - minutes * 60_000),
          action: 'patient_form_section_saved',
          entity: 'admission',
          entityId: r.id,
          patientId: r.patientId,
          details,
          outcome: 'success',
        },
      });
    await saved(90, 'Salud');
    await saved(12, 'Salud');
    await saved(11, 'Salud');
    await saved(10, 'Desarrollo');
    const { events } = await activity(r.patientId);
    expect(events.map((e) => [e.details, e.times])).toEqual([
      ['Desarrollo', 1],
      ['Salud', 1],
      ['Salud', 1],
    ]);
  });

  it('tells the admission, and what changed in their data', async () => {
    const { id } = await createAdmission(prisma, {
      fullName: 'Lucía Actividad',
      admittedOn: daysAgo(5),
      inChargeId: ana.userId,
      values: {
        ...CONTACT_VALUES,
        NATIONAL_ID: String(randomInt(10_000_000, 99_999_999)),
      },
    });
    const area = await prisma.area.findUniqueOrThrow({
      where: { name: 'Psicología' },
    });
    await prisma.userArea.upsert({
      where: { userId_areaId: { userId: ana.userId, areaId: area.id } },
      update: {},
      create: { userId: ana.userId, areaId: area.id },
    });
    // Before there is a patient.
    await director.get(`/admissions/${id}`).expect(200);
    await director
      .post(`/admissions/${id}/assign`, {
        areaId: area.id,
        therapistId: ana.userId,
      })
      .expect(204);
    const { patientId } = await prisma.admission.findUniqueOrThrow({
      where: { id },
    });
    const form = (await therapist.get(`/patients/${patientId}/form`))
      .body as PatientFormPage;
    const section = form.sections.find((s) =>
      s.questions.some((q) => q.field === 'PHONE'),
    )!;
    const question = section.questions.find((q) => q.field === 'PHONE')!;
    await therapist
      .put(`/patients/${patientId}/form/${id}/sections/${section.id}`, {
        answers: [{ questionId: question.id, entry: 0, value: '11 4444-9999' }],
      })
      .expect(200);
    const { events } = await activity(patientId!);
    expect(events.map((e) => e.action)).toEqual([
      'patient_form_section_saved',
      'patient_form_viewed',
      'patient_assigned',
      'admission_viewed',
    ]);
    expect(events[0]!.changes).toEqual([
      {
        label: question.label,
        before: CONTACT_VALUES.PHONE,
        after: '11 4444-9999',
      },
    ]);
    expect(events[2]!.details).toBe('Psicología · Ana Prueba');
  });

  it('is only for Dirección, and can not be changed', async () => {
    const r = await newRecord(prisma, ana.userId);
    await therapist.get(`/patients/${r.patientId}/activity`).expect(403);
    await director
      .get('/patients/00000000-0000-4000-8000-000000000000/activity')
      .expect(404);
    const { events } = await activity(r.patientId);
    expect(events).toMatchObject([
      { action: 'patient_activity_viewed', denied: true },
    ]);
    // Dirección's own reading is kept, though the list leaves it out.
    await activity(r.patientId);
    expect(
      await prisma.activityLog.count({
        where: {
          patientId: r.patientId,
          action: 'patient_activity_viewed',
          outcome: 'success',
        },
      }),
    ).toBe(2);
    expect((await activity(r.patientId)).total).toBe(1);
    const where = { id: events[0]!.id };
    await expect(prisma.activityLog.delete({ where })).rejects.toThrow();
    await expect(
      prisma.activityLog.update({ where, data: { outcome: 'success' } }),
    ).rejects.toThrow();
  });

  it('exports every page with the filters, and says who did', async () => {
    const r = await newRecord(prisma, ana.userId);
    // More than a page, an hour apart so they aren't gathered.
    for (let i = 1; i <= 52; i++) await event(r, i * 60);
    await event(r, 5, { action: 'clinical_record_closed' });
    const path = `/patients/${r.patientId}/activity/export`;
    const exported = async (body: object) =>
      (await director.post(path, body).expect(200)).body as ExportedActivity;

    const all = await exported({});
    expect(all.total).toBe(53);
    expect(all.events).toHaveLength(53);
    expect(all.events[0]).toMatchObject({ action: 'clinical_record_closed' });
    const records = await exported({ kind: 'RECORDS', record: r.id });
    expect(records.events).toHaveLength(1);
    const old = await exported({ until: all.events[1]!.at });
    expect(old.total).toBe(52);

    const copies = await activity(r.patientId, '?kind=COPIES');
    expect(copies.events).toMatchObject([
      { action: 'patient_activity_exported', details: '52', area: null },
      { details: '1 · RECORDS', area: 'Psicología' },
      { details: '53', area: null },
    ]);
  });

  it('gives nothing to who can’t see it, nor without its row in the log', async () => {
    const r = await newRecord(prisma, ana.userId);
    const path = `/patients/${r.patientId}/activity/export`;
    await therapist.post(path, {}).expect(403);
    expect((await activity(r.patientId)).events).toMatchObject([
      { action: 'patient_activity_exported', denied: true },
    ]);
    const record = vi
      .spyOn(app.get(ActivityLogService), 'record')
      .mockRejectedValue(new Error('log down'));
    await director.post(path, {}).expect(500);
    record.mockRestore();
  });
});
