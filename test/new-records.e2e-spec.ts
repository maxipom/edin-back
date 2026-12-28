import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { Signer } from '../prisma/clinical-fixtures.js';
import type { RecordOption } from '../src/clinical-records/new-records.service.js';
import type {
  MyPatients,
  PatientPage,
} from '../src/clinical-records/patients.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { MemberDetail } from '../src/team/member.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// HU-57. Own users: e2e-open-*; every test creates its own patient.
const DIRECTOR = 'e2e-open-director@edin.test';
const ADMISSIONS = 'e2e-open-admissions@edin.test';
const ANA = 'e2e-open-ana@edin.test';
const BRUNO = 'e2e-open-bruno@edin.test';

describe('Abrir historia clínica en otra área (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let bruno: Signer;
  let psychology: string;
  let education: string;
  let director: ReturnType<typeof as>;
  let admissions: ReturnType<typeof as>;
  let therapist: ReturnType<typeof as>;
  let other: ReturnType<typeof as>;

  const open = (
    patientId: string,
    areaId: string,
    therapistId: string,
    who = director,
  ) =>
    who.post(`/patients/${patientId}/clinical-records`, {
      areaId,
      therapistId,
    });

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    await prepareMember(prisma, ADMISSIONS, ['Admisión']);
    ana = await prepareTherapist(prisma, ANA, 'Ana', '12.345');
    bruno = await prepareTherapist(prisma, BRUNO, 'Bruno', '23.456');
    const area = async (name: string) =>
      (await prisma.area.findUniqueOrThrow({ where: { name } })).id;
    psychology = await area('Psicología');
    education = await area('Psicopedagogía');
    await prisma.userArea.deleteMany({
      where: { userId: { in: [ana.userId, bruno.userId] } },
    });
    await prisma.userArea.createMany({
      data: [
        { userId: ana.userId, areaId: psychology },
        { userId: ana.userId, areaId: education },
        { userId: bruno.userId, areaId: education },
      ],
    });
    director = as(app, await login(app, DIRECTOR));
    admissions = as(app, await login(app, ADMISSIONS));
    therapist = as(app, await login(app, ANA));
    other = as(app, await login(app, BRUNO));
  });

  afterAll(() => app.close());

  it('lists the areas with their therapists and what is already open', async () => {
    const record = await newRecord(prisma, ana.userId);
    const options = (
      await director
        .get(`/patients/${record.patientId}/record-options`)
        .expect(200)
    ).body as RecordOption[];
    const psy = options.find((o) => o.id === psychology)!;
    expect(psy.openRecord).toEqual({
      id: record.id,
      therapistName: 'Ana Prueba',
    });
    const edu = options.find((o) => o.id === education)!;
    expect(edu.openRecord).toBeNull();
    expect(edu.therapists.map((t) => t.id)).toEqual(
      expect.arrayContaining([ana.userId, bruno.userId]),
    );
    const counts = edu.therapists.map((t) => t.patients);
    expect(counts).toEqual(counts.toSorted((a, b) => a - b));
  });

  it('opens it empty, with today, and logs who, where and with whom', async () => {
    const { patientId } = await newRecord(prisma, ana.userId);
    const res = await open(patientId, education, bruno.userId).expect(201);
    const { id } = res.body as { id: string };
    const page = (await director.get(`/patients/${patientId}`))
      .body as PatientPage;
    expect(page.canOpenRecord).toBe(true);
    expect(page.clinicalRecords.find((r) => r.id === id)).toMatchObject({
      area: 'Psicopedagogía',
      therapistName: 'Bruno Prueba',
      closedAt: null,
      lastEvolutionDate: null,
      diagnosis: null,
    });
    const row = await prisma.clinicalRecord.findUniqueOrThrow({
      where: { id },
    });
    expect(row.openedAt.toISOString()).toContain(daysAgo(0));

    // It's in his "Mis pacientes", and he doesn't learn about the other one.
    const mine = (await other.get('/my-patients')).body as MyPatients;
    expect(mine.inTreatment.some((p) => p.patientId === patientId)).toBe(true);
    const his = (await other.get(`/patients/${patientId}`)).body as PatientPage;
    expect(his.clinicalRecords.map((r) => r.id)).toEqual([id]);
    expect(his.canOpenRecord).toBe(false);

    const log = await prisma.activityLog.findFirstOrThrow({
      where: { clinicalRecordId: id, action: 'clinical_record_opened' },
    });
    expect(log).toMatchObject({
      patientId,
      outcome: 'success',
      details: 'Psicopedagogía · Bruno Prueba',
    });
  });

  it('the same therapist can treat them in two areas', async () => {
    const { patientId } = await newRecord(prisma, ana.userId);
    await open(patientId, education, ana.userId).expect(201);
    const page = (await therapist.get(`/patients/${patientId}`))
      .body as PatientPage;
    expect(page.clinicalRecords).toHaveLength(2);
    // For the Equipo screen it's one patient, not two.
    const patients = async () =>
      (
        (await director.get(`/team/members/${ana.userId}`).expect(200))
          .body as MemberDetail
      ).patients.inTreatment;
    const before = await patients();
    const another = await newRecord(prisma, ana.userId);
    expect(await patients()).toBe(before + 1);
    await open(another.patientId, education, ana.userId).expect(201);
    expect(await patients()).toBe(before + 1);
  });

  it('not over one that is open in the area; yes once it was closed', async () => {
    const record = await newRecord(prisma, ana.userId);
    const res = await open(record.patientId, psychology, ana.userId);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'AREA_TAKEN',
      clinicalRecordId: record.id,
      area: 'Psicología',
      therapistName: 'Ana Prueba',
    });
    await director
      .post(`/clinical-records/${record.id}/close`, { reason: 'Cambio' })
      .expect(204);
    // Before opening another one, the screen offers to reopen the closed one.
    const options = (
      await director.get(`/patients/${record.patientId}/record-options`)
    ).body as RecordOption[];
    const psy = options.find((o) => o.id === psychology)!;
    expect(psy).toMatchObject({
      openRecord: null,
      closedRecord: {
        id: record.id,
        therapistName: 'Ana Prueba',
        closedOn: daysAgo(0),
      },
    });
    expect(options.find((o) => o.id === education)!.closedRecord).toBeNull();
    await open(record.patientId, psychology, ana.userId).expect(201);
  });

  it('two at the same time: one is opened, the other learns with whom', async () => {
    const { patientId } = await newRecord(prisma, ana.userId);
    const [a, b] = await Promise.all([
      open(patientId, education, ana.userId),
      open(patientId, education, bruno.userId),
    ]);
    expect([a.status, b.status].toSorted((x, y) => x - y)).toEqual([201, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body).toMatchObject({ code: 'AREA_TAKEN' });
  });

  it('refuses someone who does not treat in that area', async () => {
    const { patientId } = await newRecord(prisma, ana.userId);
    const res = await open(patientId, psychology, bruno.userId);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'THERAPIST_UNAVAILABLE' });
    const blank = await director.post(
      `/patients/${patientId}/clinical-records`,
      {},
    );
    expect(blank.body).toMatchObject({
      fields: { areaId: 'REQUIRED', therapistId: 'REQUIRED' },
    });
  });

  it('only Dirección: the rest get 403, and it is logged', async () => {
    const { patientId } = await newRecord(prisma, ana.userId);
    for (const who of [therapist, admissions]) {
      await open(patientId, education, bruno.userId, who).expect(403);
      await who.get(`/patients/${patientId}/record-options`).expect(403);
    }
    expect(await prisma.clinicalRecord.count({ where: { patientId } })).toBe(1);
    expect(
      await prisma.activityLog.count({
        where: { patientId, outcome: 'denied' },
      }),
    ).toBe(4);
  });
});
