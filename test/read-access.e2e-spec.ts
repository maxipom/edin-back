import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import {
  createDocument,
  createEvolution,
  type Signer,
} from '../prisma/clinical-fixtures.js';
import { addMonth, centerDay } from '../src/clinical-records/clinical-dates.js';
import type { ClinicalRecordPage } from '../src/clinical-records/clinical-records.service.js';
import type {
  MyPatients,
  PatientPage,
} from '../src/clinical-records/patients.service.js';
import type { AccessOptions } from '../src/clinical-records/read-access.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// HU-30. Own users: e2e-read-*; every test creates its own patient. Bruno
// has the record (Psicología) and Ana treats the same patient (Psicopedagogía).
const DIRECTOR = 'e2e-read-director@edin.test';
const ANA = 'e2e-read-ana@edin.test';
const BRUNO = 'e2e-read-bruno@edin.test';
const CARLA = 'e2e-read-carla@edin.test';

describe('Acceso a una historia clínica anterior (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let bruno: Signer;
  let carla: Signer;
  let education: string;
  let director: ReturnType<typeof as>;
  let reader: ReturnType<typeof as>;
  let owner: ReturnType<typeof as>;

  const until = addMonth(centerDay(new Date()));

  /** Bruno's closed record and Ana's open one, of the same patient. */
  const prepare = async ({ closed = true } = {}) => {
    const old = await newRecord(prisma, bruno.userId, {
      ...(closed ? { closed: { on: daysAgo(10), reason: 'Se mudó' } } : {}),
      diagnoses: [{ status: 'DEFINITIVE', text: 'Trastorno adaptativo' }],
    });
    const evolution = await createEvolution(prisma, {
      clinicalRecordId: old.id,
      signer: bruno,
      sessionDate: daysAgo(20),
      modality: 'IN_PERSON',
      sections: [['Desarrollo', 'Texto de la sesión']],
    });
    const mine = await prisma.clinicalRecord.create({
      data: {
        patientId: old.patientId,
        therapistId: ana.userId,
        areaId: education,
        openedAt: new Date(daysAgo(3)),
      },
    });
    return { old, evolution, mine, patientId: old.patientId };
  };
  const grant = (recordId: string, therapistId = ana.userId, who = director) =>
    who.post(`/clinical-records/${recordId}/accesses`, { therapistId });
  const recordPage = async (id: string, who = director) =>
    (await who.get(`/clinical-records/${id}`).expect(200))
      .body as ClinicalRecordPage;
  const patientPage = async (id: string, who = reader) =>
    (await who.get(`/patients/${id}`).expect(200)).body as PatientPage;
  /** As if the month had passed. The row can't be edited: added like this. */
  const expired = (clinicalRecordId: string, expiresOn: string) =>
    prisma.recordAccess.create({
      data: {
        clinicalRecordId,
        readerId: ana.userId,
        grantedById: ana.userId,
        grantedAt: new Date(`${daysAgo(40)}T12:00:00Z`),
        expiresOn: new Date(expiresOn),
      },
    });

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    ana = await prepareTherapist(prisma, ANA, 'Ana', '12.345');
    bruno = await prepareTherapist(prisma, BRUNO, 'Bruno', '23.456');
    carla = await prepareTherapist(prisma, CARLA, 'Carla', '34.567');
    education = (
      await prisma.area.findUniqueOrThrow({ where: { name: 'Psicopedagogía' } })
    ).id;
    director = as(app, await login(app, DIRECTOR));
    reader = as(app, await login(app, ANA));
    owner = as(app, await login(app, BRUNO));
  });

  afterAll(() => app.close());

  it('offers who treats the patient now, and until when it would be', async () => {
    const { old, mine } = await prepare();
    const options = async (id: string) =>
      (await director.get(`/clinical-records/${id}/access-options`).expect(200))
        .body as AccessOptions;
    expect(await options(old.id)).toEqual({
      until,
      candidates: [
        {
          id: ana.userId,
          firstName: 'Ana',
          lastName: 'Prueba',
          areas: ['Psicopedagogía'],
        },
      ],
    });
    // The one in charge isn't offered, nor who stopped treating them.
    expect((await options(mine.id)).candidates).toEqual([]);
    // Nor who already can.
    await grant(old.id).expect(204);
    expect((await options(old.id)).candidates).toEqual([]);
    const again = await grant(old.id);
    expect(again.body).toMatchObject({ code: 'ALREADY_GRANTED' });
    const outsider = await grant(old.id, carla.userId);
    expect(outsider.body).toMatchObject({ code: 'THERAPIST_UNAVAILABLE' });
  });

  it('the therapist reads it, without actions nor why it was closed', async () => {
    const { old, mine, patientId } = await prepare();
    await reader.get(`/clinical-records/${old.id}`).expect(403);
    expect((await patientPage(patientId)).previousRecords).toEqual([]);

    await grant(old.id).expect(204);
    const patient = await patientPage(patientId);
    expect(patient.previousRecords).toEqual([
      {
        id: old.id,
        area: 'Psicología',
        therapistName: 'Bruno Prueba',
        readableUntil: until,
      },
    ]);
    expect(patient.clinicalRecords.map((r) => r.id)).toEqual([mine.id]);

    const page = await recordPage(old.id, reader);
    expect(page).toMatchObject({
      readableUntil: until,
      evolutionCount: 1,
      closure: null,
      pastClosures: [],
      isTreatingTherapist: false,
      canAddNote: false,
      canClose: false,
      canReopen: false,
      canRecordDiagnosis: false,
      canGrantAccess: false,
      readers: [],
      draft: null,
    });
    expect(page.closedAt).not.toBeNull();
    expect(page.evolutions[0]?.sections[0]?.text).toBe('Texto de la sesión');
    await reader.get(`/clinical-records/${old.id}/evolutions`).expect(200);
    await reader.get(`/clinical-records/${old.id}/diagnoses`).expect(200);
    expect(JSON.stringify(page)).not.toContain('Se mudó');

    // It isn't one of theirs.
    const list = (await reader.get('/my-patients')).body as MyPatients;
    expect(
      [...list.inTreatment, ...list.closed].filter(
        (p) => p.patientId === patientId,
      ),
    ).toHaveLength(1);
  });

  it('only reads: writing by the API is refused', async () => {
    const { old, evolution } = await prepare({ closed: false });
    await grant(old.id).expect(204);
    const url = `/clinical-records/${old.id}`;
    const tries: [string, object][] = [
      [
        'drafts',
        {
          format: 'FREE_TEXT',
          modality: 'IN_PERSON',
          sessionDate: daysAgo(0),
          texts: ['Hola'],
        },
      ],
      [
        `evolutions/${evolution.id}/notes`,
        { id: crypto.randomUUID(), text: 'Nota' },
      ],
      ['diagnoses', { status: 'DEFINITIVE', text: 'Otro' }],
      ['close', { reason: 'Alta' }],
      ['reopen', {}],
      ['accesses', { therapistId: carla.userId }],
    ];
    for (const [path, body] of tries) {
      const res = await reader.post(`${url}/${path}`, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    await reader.get(`${url}/access-options`).expect(403);
    await reader.get(`${url}/close-check`).expect(403);
    expect(
      await prisma.evolution.count({ where: { clinicalRecordId: old.id } }),
    ).toBe(1);
  });

  it('opens that record and no other one, nor its documents', async () => {
    const { old, patientId } = await prepare();
    const third = await prisma.clinicalRecord.create({
      data: {
        patientId,
        therapistId: carla.userId,
        areaId: old.areaId,
        openedAt: new Date(daysAgo(2)),
      },
    });
    const type = await prisma.documentType.findFirstOrThrow({
      where: { scope: 'PATIENT' },
    });
    await createDocument(prisma, {
      patientId,
      areaId: old.areaId,
      documentTypeId: type.id,
      title: 'Informe de psicología',
      fileName: 'informe.pdf',
      mimeType: 'application/pdf',
      uploadedById: bruno.personId,
      uploadedAt: new Date(),
    });
    await grant(old.id).expect(204);
    const patient = await patientPage(patientId);
    expect(patient.previousRecords.map((r) => r.id)).toEqual([old.id]);
    expect(patient.documents).toEqual([]);
    await reader.get(`/clinical-records/${third.id}`).expect(403);
  });

  it('expires after its last day, and says so by URL', async () => {
    const { old, patientId } = await prepare();
    await expired(old.id, daysAgo(0));
    // The last day counts.
    await reader.get(`/clinical-records/${old.id}`).expect(200);

    const other = await prepare();
    await expired(other.old.id, daysAgo(1));
    const res = await reader.get(`/clinical-records/${other.old.id}`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'RECORD_ACCESS_EXPIRED',
      expiredOn: daysAgo(1),
    });
    expect((await patientPage(other.patientId)).previousRecords).toEqual([]);
    expect((await patientPage(patientId)).previousRecords).toHaveLength(1);

    // Giving it again starts another month.
    await grant(other.old.id).expect(204);
    expect((await recordPage(other.old.id, reader)).readableUntil).toBe(until);
    const rows = await prisma.recordAccess.findMany({
      where: { clinicalRecordId: other.old.id },
      orderBy: { grantedAt: 'asc' },
    });
    expect(rows.map((r) => r.endReason)).toEqual(['EXPIRED', null]);
  });

  it('Dirección sees who can read it and removes it', async () => {
    const { old, patientId } = await prepare();
    await grant(old.id).expect(204);
    const page = await recordPage(old.id);
    expect(page.canGrantAccess).toBe(true);
    expect(page.closure?.reason).toBe('Se mudó');
    expect(page.readers).toEqual([
      { accessId: expect.any(String) as string, name: 'Ana Prueba', until },
    ]);
    // The one in charge doesn't learn who reads it.
    expect((await recordPage(old.id, owner)).readers).toEqual([]);

    const url = `/clinical-records/${old.id}/accesses/${page.readers[0]!.accessId}`;
    await reader.delete(url).expect(403);
    await director.delete(url).expect(204);
    await director.delete(url).expect(204);
    const res = await reader.get(`/clinical-records/${old.id}`).expect(403);
    expect(res.body).toMatchObject({ code: 'RECORD_FORBIDDEN' });
    expect((await recordPage(old.id)).readers).toEqual([]);

    const log = await prisma.activityLog.findMany({
      where: {
        patientId,
        outcome: 'success',
        action: { in: ['record_access_granted', 'record_access_revoked'] },
      },
      orderBy: { occurredAt: 'asc' },
    });
    expect(log.map((l) => [l.action, l.details])).toEqual([
      ['record_access_granted', `Ana Prueba · ${until}`],
      ['record_access_revoked', `Ana Prueba · ${until}`],
    ]);
  });

  it('ends when their treatment is closed, also if it is reopened', async () => {
    const { old, mine } = await prepare();
    await grant(old.id).expect(204);
    await reader
      .post(`/clinical-records/${mine.id}/close`, { reason: 'Alta' })
      .expect(204);
    await reader.get(`/clinical-records/${old.id}`).expect(403);
    await director.post(`/clinical-records/${mine.id}/reopen`).expect(204);
    await reader.get(`/clinical-records/${old.id}`).expect(403);
    const row = await prisma.recordAccess.findFirstOrThrow({
      where: { clinicalRecordId: old.id },
    });
    expect(row.endReason).toBe('TREATMENT_CLOSED');
  });

  it('ends when their account is disabled', async () => {
    const { old, patientId } = await prepare();
    await prisma.clinicalRecord.create({
      data: {
        patientId,
        therapistId: carla.userId,
        areaId: old.areaId,
        openedAt: new Date(daysAgo(2)),
      },
    });
    await grant(old.id, carla.userId).expect(204);
    await director.post(`/team/members/${carla.userId}/disable`);
    const row = await prisma.recordAccess.findFirstOrThrow({
      where: { clinicalRecordId: old.id },
    });
    expect(row.endReason).toBe('USER_DISABLED');
    expect((await recordPage(old.id)).readers).toEqual([]);
  });

  it('each reading is logged', async () => {
    const { old } = await prepare();
    await grant(old.id).expect(204);
    await recordPage(old.id, reader);
    const log = await prisma.activityLog.findFirst({
      where: {
        clinicalRecordId: old.id,
        action: 'clinical_record_viewed',
        actorId: ana.personId,
        outcome: 'success',
      },
    });
    expect(log).not.toBeNull();
  });

  it('the database keeps every access as it was given', async () => {
    const { old } = await prepare();
    const row = await expired(old.id, daysAgo(0));
    await expect(
      prisma.recordAccess.update({
        where: { id: row.id },
        data: { expiresOn: new Date('2030-01-01') },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.recordAccess.delete({ where: { id: row.id } }),
    ).rejects.toThrow();
  });
});
