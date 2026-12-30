import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createAdmission } from '../prisma/admission-fixtures.js';
import {
  createPatient,
  createRecord,
  type Signer,
} from '../prisma/clinical-fixtures.js';
import type { RegistryPage } from '../src/patient-registry/patient-registry.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { as, daysAgo, prepareTherapist } from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// HU-21. Nothing is deleted between runs, so each run searches its own last
// name and never counts globally.
const LAST = `Registro${randomInt(1e9)}`;
const dni = () => String(randomInt(10_000_000, 99_999_999));

describe('Registro general de pacientes (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let director: ReturnType<typeof as>;
  let psy: string;
  let ped: string;

  const search = async (body: object, who = director) =>
    (
      await who
        .post('/patient-registry/search', {
          tab: 'TREATMENT',
          q: LAST,
          ...body,
        })
        .expect(200)
    ).body as RegistryPage;

  const patient = async (
    firstName: string,
    records: { areaId?: string; opened: number; closed?: number }[],
    nationalId = dni(),
  ) => {
    const p = await createPatient(prisma, {
      firstName,
      lastName: LAST,
      nationalId,
      modality: firstName === 'Álvaro' ? 'VIRTUAL' : 'IN_PERSON',
    });
    for (const r of records) {
      await createRecord(prisma, {
        patientId: p.id,
        therapistId: ana.userId,
        areaId: r.areaId ?? psy,
        openedAt: daysAgo(r.opened),
        ...(r.closed === undefined
          ? {}
          : { closed: { on: daysAgo(r.closed), reason: 'Alta acordada' } }),
      });
    }
    return p.id;
  };

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    ana = await prepareTherapist(
      prisma,
      'e2e-reg-ana@edin.test',
      'Ana',
      '11.111',
    );
    await prepareMember(prisma, 'e2e-reg-director@edin.test', ['Dirección']);
    director = as(app, await login(app, 'e2e-reg-director@edin.test'));
    const areaOf = async (name: string) =>
      (await prisma.area.findUniqueOrThrow({ where: { name } })).id;
    [psy, ped] = await Promise.all([
      areaOf('Psicología'),
      areaOf('Psicopedagogía'),
    ]);
    const admission = await prepareMember(prisma, 'e2e-reg-adm@edin.test', [
      'Admisión',
    ]);
    const back = dni();
    const treated = dni();
    await patient('Zoe', [{ opened: 5 }]);
    await patient(
      'Álvaro',
      [{ opened: 40 }, { areaId: ped, opened: 3 }],
      treated,
    );
    await patient('Cerrada', [{ opened: 90, closed: 10 }]);
    // Closed, and asking to come back: still here, besides "Admisiones".
    await patient('Vuelve', [{ opened: 90, closed: 30 }], back);
    for (const [name, nationalId] of [
      ['Vuelve', back],
      ['Álvaro', treated],
      ['Nueva', dni()],
    ] as const) {
      await createAdmission(prisma, {
        fullName: `${name} ${LAST}`,
        admittedOn: daysAgo(2),
        inChargeId: admission.id,
        values: { NATIONAL_ID: nationalId, PHONE: '11 4444-0000' },
      });
    }
  });
  afterAll(() => app.close());

  it('puts each person in only one tab', async () => {
    const page = await search({});
    expect(page.counts).toEqual({ TREATMENT: 2, CLOSED: 2 });
    // Overdue first; both records in their row.
    expect(page.treatment.map((r) => r.name)).toEqual([
      `Álvaro ${LAST}`,
      `Zoe ${LAST}`,
    ]);
    expect(page.treatment[0]!.records).toMatchObject([
      { area: 'Psicología', therapistName: 'Ana Prueba', overdue: true },
      { area: 'Psicopedagogía', overdue: false, therapistActive: true },
    ]);
    // The DNI is in the form, not here.
    expect(page.treatment[0]).not.toHaveProperty('nationalId');
    const { closed } = await search({ tab: 'CLOSED' });
    expect(closed).toMatchObject([
      {
        name: `Cerrada ${LAST}`,
        reason: 'Alta acordada',
        closedOn: daysAgo(10),
      },
      { name: `Vuelve ${LAST}`, closedOn: daysAgo(30) },
    ]);
  });

  it('combines filters', async () => {
    expect((await search({ areaId: ped })).counts).toEqual({
      TREATMENT: 1,
      CLOSED: 0,
    });
    expect((await search({ q: `alvaro ${LAST}` })).counts.TREATMENT).toBe(1);
  });

  it('has no tab for admissions: they have their own list', async () => {
    await director
      .post('/patient-registry/search', { tab: 'ADMISSION' })
      .expect(400);
    expect((await search({ q: `nueva ${LAST}` })).counts).toEqual({
      TREATMENT: 0,
      CLOSED: 0,
    });
  });

  it('pages, and gives the last one when asked for one after', async () => {
    const last = `Paginas${randomInt(1e9)}`;
    for (let i = 0; i < 21; i++) {
      const p = await createPatient(prisma, {
        firstName: `P${String(i).padStart(2, '0')}`,
        lastName: last,
      });
      await createRecord(prisma, {
        patientId: p.id,
        therapistId: ana.userId,
        areaId: psy,
        openedAt: daysAgo(1),
      });
    }
    const first = await search({ q: last });
    expect(first.treatment).toHaveLength(20);
    const after = await search({ q: last, page: 9 });
    expect(after.page).toBe(2);
    expect(after.treatment.map((r) => r.name)).toEqual([`P20 ${last}`]);
  });

  it('warns of copies only to who issues them, and of inactive therapists', async () => {
    const leaver = await prepareTherapist(
      prisma,
      'e2e-reg-leaver@edin.test',
      'Leo',
      '1',
    );
    const p = await createPatient(prisma, {
      firstName: 'Copia',
      lastName: LAST,
    });
    const r = await createRecord(prisma, {
      patientId: p.id,
      therapistId: leaver.userId,
      areaId: psy,
      openedAt: daysAgo(1),
    });
    await prisma.user.update({
      where: { id: leaver.userId },
      data: { status: 'DISABLED' },
    });
    await prisma.copyRequest.create({
      data: {
        patientId: p.id,
        clinicalRecordId: r.id,
        requestedById: leaver.userId,
        requester: 'COURT',
        reason: 'Oficio',
      },
    });
    const page = await search({});
    expect(page.treatment[0]).toMatchObject({
      name: `Copia ${LAST}`,
      copyDueAt: expect.any(String) as string,
      records: [{ therapistActive: false }],
    });
    expect(page.totals.pendingCopies).toBeGreaterThan(0);
    expect(page.totals.withoutTherapist).toBeGreaterThan(0);

    await prepareMember(prisma, 'e2e-reg-coord@edin.test', ['Coordinación']);
    const coordinator = as(app, await login(app, 'e2e-reg-coord@edin.test'));
    const seen = await search({}, coordinator);
    expect(seen.treatment.every((row) => row.copyDueAt === null)).toBe(true);
    expect(seen.totals.pendingCopies).toBe(0);
  });

  it('logs who looked, never what they searched for', async () => {
    const actor = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e-reg-director@edin.test' },
    });
    const where = {
      actorId: actor.personId,
      action: 'patient_registry_viewed',
      outcome: 'success',
    };
    const before = await prisma.activityLog.count({ where });
    await search({ q: LAST });
    expect(await prisma.activityLog.count({ where })).toBe(before + 1);
    expect(
      await prisma.activityLog.count({
        where: { ...where, NOT: { details: null } },
      }),
    ).toBe(0);
  });

  it('is only for who sees every record', async () => {
    for (const email of ['e2e-reg-ana@edin.test', 'e2e-reg-adm@edin.test']) {
      const who = as(app, await login(app, email));
      await who
        .post('/patient-registry/search', { tab: 'TREATMENT' })
        .expect(403);
      await who.get('/patient-registry/options').expect(403);
    }
    const options = await director.get('/patient-registry/options').expect(200);
    expect(options.body).toMatchObject({
      areas: expect.arrayContaining([
        { id: psy, name: 'Psicología' },
      ]) as object,
    });
  });
});
