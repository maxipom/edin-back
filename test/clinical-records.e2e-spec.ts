import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  createDocument,
  createEvolution,
  createPatient,
  createRecord,
  patientDocumentType,
  type Signer,
} from '../prisma/clinical-fixtures.js';
import { centerDay } from '../src/clinical-records/clinical-dates.js';
import type {
  ClinicalRecordPage,
  EvolutionsPage,
} from '../src/clinical-records/clinical-records.service.js';
import type {
  MyPatients,
  PatientPage,
} from '../src/clinical-records/patients.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-hc-*@edin.test. Nothing is deleted (ADR-005), so every run creates
// new patients: they are only looked up by id, never counted globally,
// except "Mis pacientes" of the run's own therapist (cleared below).
const THERAPIST = 'e2e-hc-therapist@edin.test';
const OTHER_THERAPIST = 'e2e-hc-other@edin.test';
const DIRECTOR = 'e2e-hc-director@edin.test';
const SECRETARY = 'e2e-hc-secretary@edin.test';
const COORDINATOR = 'e2e-hc-coordinator@edin.test';
const ADMISSIONS = 'e2e-hc-admissions@edin.test';

/** "YYYY-MM-DD", n days before today in Buenos Aires. */
const daysAgo = (n: number) =>
  centerDay(new Date(Date.now() - n * 24 * 60 * 60_000));

describe('Historias clínicas · HU-20, HU-22, HU-24 (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let therapist: string;
  let other: string;
  let director: string;
  let secretary: string;
  let coordinator: string;
  let admissions: string;
  let psyId: string;
  let bruno: Signer;
  // DNI is unique and tests never delete: a new one each run.
  const nationalId = String(Date.now()).slice(-8);
  let ana: Signer;
  let lucia: string; // patient with a psychology record (Ana) and another area
  let luciaRecord: string;
  let otherAreaRecord: string;
  let mateo: string; // on time
  let tomas: string; // no evolutions, opened 30 days ago: late
  let closedPatient: string;
  let foreignPatient: string;

  const get = (path: string, cookie: string) =>
    request(app.getHttpServer()).get(path).set('Cookie', cookie);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    const anaUser = await prepareMember(prisma, THERAPIST, ['Terapeuta'], {
      firstName: 'Ana',
      lastName: 'Gómez',
    });
    await prisma.user.update({
      where: { id: anaUser.id },
      data: { licenseNumber: '12.345' },
    });
    ana = {
      userId: anaUser.id,
      personId: anaUser.personId,
      name: 'Ana Gómez',
      licenseNumber: '12.345',
    };
    const otherUser = await prepareMember(
      prisma,
      OTHER_THERAPIST,
      ['Terapeuta'],
      { firstName: 'Bruno', lastName: 'Paz' },
    );
    bruno = {
      userId: otherUser.id,
      personId: otherUser.personId,
      name: 'Bruno Paz',
      licenseNumber: null,
    };
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    await prepareMember(prisma, COORDINATOR, ['Coordinación']);
    await prepareMember(prisma, ADMISSIONS, ['Admisión']);
    await prepareMember(prisma, SECRETARY, ['Secretaría']);

    const [psy, ped] = await Promise.all([
      prisma.area.findUniqueOrThrow({ where: { name: 'Psicología' } }),
      prisma.area.findUniqueOrThrow({ where: { name: 'Psicopedagogía' } }),
    ]);

    psyId = psy.id;

    // Earlier runs left records for Ana: close them all, so "Mis pacientes"
    // only has this run's open ones. (A test-only shortcut: closing is
    // its own story.)
    await prisma.clinicalRecord.updateMany({
      where: { therapistId: anaUser.id, closedAt: null },
      data: { closedAt: new Date('2020-01-01T15:00:00Z') },
    });

    // Lucía: late (last evolution 23 days ago), two areas, documents.
    const l = await createPatient(prisma, {
      firstName: 'Lucía',
      lastName: 'Paredes',
      nationalId,
      birthDate: '1992-03-01',
      phone: '11 5555-1234',
      email: 'lucia.paredes@correo.test',
      address: 'Av. Siempreviva 742',
      modality: 'IN_PERSON',
      healthInsurance: 'OSDE',
      healthInsurancePlan: '210',
      emergencyContact: {
        firstName: 'Marta',
        lastName: 'Paredes',
        relationship: 'madre',
        phone: '11 5555-9876',
      },
    });
    lucia = l.id;
    const lr = await createRecord(prisma, {
      patientId: lucia,
      therapistId: ana.userId,
      areaId: psy.id,
      openedAt: '2025-03-10',
      diagnoses: [
        { status: 'PRESUMPTIVE', text: 'Trastorno adaptativo' },
        { status: 'PRESUMPTIVE', text: 'Trastorno de ansiedad' },
      ],
    });
    luciaRecord = lr.id;
    // 12 signed evolutions, one a week, the newest 23 days ago; plus a draft
    // and a discarded one.
    for (let i = 0; i < 12; i++) {
      await createEvolution(prisma, {
        clinicalRecordId: luciaRecord,
        signer: ana,
        sessionDate: daysAgo(23 + 7 * i),
        modality: i % 2 ? 'VIRTUAL' : 'IN_PERSON',
        sections: [
          ['Objetivos de la sesión', `Objetivo ${i}`],
          ['Intervención', i === 0 ? '' : `Intervención ${i}`],
        ],
        notes: i === 0 ? ['Primera nota', 'Segunda nota'] : [],
      });
    }
    await createEvolution(prisma, {
      clinicalRecordId: luciaRecord,
      signer: ana,
      sessionDate: daysAgo(1),
      modality: 'IN_PERSON',
      sections: [['Objetivos de la sesión', 'Borrador']],
      unsigned: true,
    });
    const discarded = await prisma.evolution.create({
      data: {
        clinicalRecordId: luciaRecord,
        authorId: ana.userId,
        sessionDate: new Date(daysAgo(3)),
        modality: 'IN_PERSON',
        format: 'INTEGRATIVE',
        discardedAt: new Date(),
      },
    });
    expect(discarded.id).toBeTruthy();
    const other2 = await createRecord(prisma, {
      patientId: lucia,
      therapistId: otherUser.id,
      areaId: ped.id,
      openedAt: '2026-05-01',
    });
    otherAreaRecord = other2.id;
    await createEvolution(prisma, {
      clinicalRecordId: otherAreaRecord,
      signer: bruno,
      sessionDate: daysAgo(400),
      modality: 'VIRTUAL',
      sections: [['Objetivos de la sesión', '<script>alert(1)</script>']],
    });
    await createEvolution(prisma, {
      clinicalRecordId: otherAreaRecord,
      signer: bruno,
      sessionDate: daysAgo(1),
      modality: 'VIRTUAL',
      sections: [['Objetivos de la sesión', 'Borrador de Bruno']],
      unsigned: true,
    });
    const consent = await patientDocumentType(
      prisma,
      'Consentimiento informado',
      true,
    );
    const report = await patientDocumentType(prisma, 'Informe', false);
    await createDocument(prisma, {
      patientId: lucia,
      documentTypeId: report.id,
      title: 'Informe para juzgado',
      fileName: 'informe.pdf',
      mimeType: 'application/pdf',
      uploadedById: ana.personId,
      uploadedAt: new Date('2026-10-15T12:00:00Z'),
    });
    await createDocument(prisma, {
      patientId: lucia,
      areaId: psy.id,
      documentTypeId: consent.id,
      title: 'Consentimiento informado · Psicología',
      fileName: 'consentimiento.pdf',
      mimeType: 'application/pdf',
      uploadedById: ana.personId,
      uploadedAt: new Date('2026-11-03T12:00:00Z'),
      signedBy: {
        personId: l.personId,
        name: 'Lucía Paredes',
        at: new Date('2026-11-03T15:00:00Z'),
      },
    });

    await createDocument(prisma, {
      patientId: lucia,
      areaId: ped.id,
      documentTypeId: consent.id,
      title: 'Consentimiento informado · Psicopedagogía',
      fileName: 'consentimiento-2.pdf',
      mimeType: 'application/pdf',
      uploadedById: bruno.personId,
      uploadedAt: new Date('2026-11-20T12:00:00Z'),
    });

    // Mateo: on time (2 days ago). Chosen name shown.
    const m = await createPatient(prisma, {
      firstName: 'Mateo',
      preferredName: 'Teo',
      lastName: 'Ruiz',
    });
    mateo = m.id;
    const mr = await createRecord(prisma, {
      patientId: mateo,
      therapistId: ana.userId,
      areaId: psy.id,
      openedAt: daysAgo(60),
    });
    await createEvolution(prisma, {
      clinicalRecordId: mr.id,
      signer: ana,
      sessionDate: daysAgo(2),
      modality: 'VIRTUAL',
      sections: [['Objetivos de la sesión', 'Algo']],
    });

    // Tomás: no evolutions, opened 30 days ago → late, most days.
    const t = await createPatient(prisma, {
      firstName: 'Tomás',
      lastName: 'Ledesma',
    });
    tomas = t.id;
    await createRecord(prisma, {
      patientId: tomas,
      therapistId: ana.userId,
      areaId: psy.id,
      openedAt: daysAgo(30),
    });

    // Closed treatment.
    const c = await createPatient(prisma, {
      firstName: 'Camila',
      lastName: 'Ortiz',
    });
    closedPatient = c.id;
    await createRecord(prisma, {
      patientId: closedPatient,
      therapistId: ana.userId,
      areaId: psy.id,
      openedAt: '2026-01-10',
      closed: { on: '2026-09-30', reason: 'Alta acordada con la familia' },
    });

    // A patient of another therapist only.
    const f = await createPatient(prisma, {
      firstName: 'Ajeno',
      lastName: 'Paciente',
    });
    foreignPatient = f.id;
    await createRecord(prisma, {
      patientId: foreignPatient,
      therapistId: otherUser.id,
      areaId: psy.id,
      openedAt: '2026-06-01',
    });

    therapist = await login(app, THERAPIST);
    other = await login(app, OTHER_THERAPIST);
    director = await login(app, DIRECTOR);
    secretary = await login(app, SECRETARY);
    coordinator = await login(app, COORDINATOR);
    admissions = await login(app, ADMISSIONS);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('HU-20 · Mis pacientes', () => {
    it('lists only the own open patients, late ones first (criteria 3, 4, 7, 8)', async () => {
      const res = await get('/my-patients', therapist).expect(200);
      const body = res.body as MyPatients;
      expect(body.inTreatment.map((p) => p.patientId)).toEqual([
        tomas,
        lucia,
        mateo,
      ]);
      const [t, l, m] = body.inTreatment;
      expect(t).toMatchObject({
        firstName: 'Tomás',
        lastEvolutionDate: null,
        overdue: true,
        hasDraft: false,
      });
      expect(l).toMatchObject({
        lastEvolutionDate: daysAgo(23),
        daysSinceLastEvolution: 23,
        overdue: true,
        // Her draft neither changes the date nor the order (CP-HU-20-05, 09).
        hasDraft: true,
        closedAt: null,
      });
      // The chosen name, not the registered one (HU-56).
      expect(m).toMatchObject({ firstName: 'Teo', overdue: false });
      expect(body.inTreatment.map((p) => p.patientId)).not.toContain(
        foreignPatient,
      );
    });

    it('closed treatments go to their own tab, without the late alert (criterion 9)', async () => {
      const res = await get('/my-patients', therapist).expect(200);
      const body = res.body as MyPatients;
      // Earlier runs leave closed patients too: look for this run's one.
      expect(
        body.closed.find((p) => p.patientId === closedPatient),
      ).toMatchObject({
        patientId: closedPatient,
        closedAt: '2026-09-30',
        overdue: false,
      });
    });

    it('needs records.treat', async () => {
      await get('/my-patients', secretary).expect(403);
    });
  });

  describe('HU-22 · Consultar paciente', () => {
    it('the therapist sees the header, only their record and the documents (criteria 2, 4, 5, 6)', async () => {
      const res = await get(`/patients/${lucia}`, therapist).expect(200);
      const page = res.body as PatientPage;
      expect(page).toMatchObject({
        firstName: 'Lucía',
        lastName: 'Paredes',
        nationalId,
        address: 'Av. Siempreviva 742',
        canViewActivity: false,
        modality: 'IN_PERSON',
        healthInsurance: 'OSDE',
        healthInsurancePlan: '210',
        phone: '11 5555-1234',
        email: 'lucia.paredes@correo.test',
        emergencyContact: {
          name: 'Marta Paredes',
          relationship: 'madre',
          phone: '11 5555-9876',
        },
        scope: 'own',
        viewerTreats: true,
      });
      expect(page.age).toBeGreaterThanOrEqual(34);
      expect(page.clinicalRecords).toEqual([
        {
          id: luciaRecord,
          area: 'Psicología',
          therapistName: 'Ana Gómez',
          closedAt: null,
          closingReason: null,
          copyDueAt: null,
          lastEvolutionDate: daysAgo(23),
          daysSinceLastEvolution: 23,
          overdue: true,
          hasDraft: true,
          diagnosis: { status: 'PRESUMPTIVE', text: 'Trastorno de ansiedad' },
        },
      ]);
      expect(page.documents).toMatchObject([
        {
          title: 'Consentimiento informado · Psicología',
          documentType: 'Consentimiento informado',
          requiresSignature: true,
          signedBy: 'Lucía Paredes',
          signedAt: '2026-11-03T15:00:00.000Z',
          uploadedBy: 'Ana Gómez',
        },
        {
          title: 'Informe para juzgado',
          requiresSignature: false,
          signedBy: null,
          signedAt: null,
          mimeType: 'application/pdf',
        },
      ]);
    });

    it('nothing in the answer tells the therapist about the other area (criteria 5 and 6)', async () => {
      const mine = await get(`/patients/${lucia}`, therapist).expect(200);
      expect(JSON.stringify(mine.body)).not.toMatch(
        /Psicopedagog|Bruno|consentimiento-2/,
      );
      const theirs = await get(`/patients/${lucia}`, other).expect(200);
      const page = theirs.body as PatientPage;
      expect(page.documents.map((d) => d.title)).toEqual([
        'Consentimiento informado · Psicopedagogía',
        'Informe para juzgado',
      ]);
      expect(page.clinicalRecords.map((r) => r.id)).toEqual([otherAreaRecord]);
      expect(JSON.stringify(page.clinicalRecords)).not.toContain('Ana');
    });

    it('missing data comes as null (criterion 2) and no documents as [] (criterion 7)', async () => {
      const res = await get(`/patients/${tomas}`, therapist).expect(200);
      expect(res.body).toMatchObject({
        age: null,
        nationalId: null,
        modality: null,
        healthInsurance: null,
        emergencyContact: null,
        documents: [],
      });
    });

    it('Dirección sees every record, by area (criterion 5)', async () => {
      const res = await get(`/patients/${lucia}`, director).expect(200);
      const page = res.body as PatientPage;
      expect(page.scope).toBe('all');
      expect(page.viewerTreats).toBe(false);
      expect(page.clinicalRecords.map((r) => r.id)).toEqual([
        luciaRecord,
        otherAreaRecord,
      ]);
      expect(page.clinicalRecords[1]).toMatchObject({
        area: 'Psicopedagogía',
        therapistName: 'Bruno Paz',
        lastEvolutionDate: daysAgo(400),
        diagnosis: null,
      });
      // Both have a draft, and Dirección isn't told (criterion 4).
      expect(page.clinicalRecords.map((r) => r.hasDraft)).toEqual([
        false,
        false,
      ]);
      expect(page.canViewActivity).toBe(true);
      expect(page.documents).toHaveLength(3);
    });

    it('a closed record shows its last reason (criterion 4)', async () => {
      const res = await get(`/patients/${closedPatient}`, therapist).expect(
        200,
      );
      expect((res.body as PatientPage).clinicalRecords[0]).toMatchObject({
        closedAt: '2026-09-30',
        closingReason: 'Alta acordada con la familia',
        overdue: false,
      });
    });

    it('a therapist can’t open someone else’s patient, nor guess ids (criterion 8)', async () => {
      const res = await get(`/patients/${foreignPatient}`, therapist).expect(
        403,
      );
      expect(res.body).toMatchObject({ code: 'PATIENT_FORBIDDEN' });
      const unknown = await get(
        '/patients/00000000-0000-4000-8000-000000000000',
        therapist,
      ).expect(403);
      expect(unknown.body).toEqual(res.body);
      await get(
        '/patients/00000000-0000-4000-8000-000000000000',
        director,
      ).expect(404);
      for (const cookie of [secretary, admissions]) {
        await get(`/patients/${lucia}`, cookie).expect(403);
      }
      const denied = await prisma.activityLog.findFirst({
        where: { action: 'patient_viewed', patientId: foreignPatient },
      });
      expect(denied).toMatchObject({
        outcome: 'denied',
        actorId: ana.personId,
        actorRole: 'Terapeuta',
      });
      expect(
        await prisma.activityLog.count({
          where: {
            action: 'patient_viewed',
            patientId: lucia,
            outcome: 'denied',
          },
        }),
      ).toBe(2);
      // Coordinación keeps records.view_all until the center decides.
      await get(`/patients/${lucia}`, coordinator).expect(200);
    });
  });

  describe('HU-24 · Consultar historia clínica', () => {
    it('header, the first 10 signed evolutions, newest first (criteria 2, 4, 5, 7)', async () => {
      const res = await get(
        `/clinical-records/${luciaRecord}`,
        therapist,
      ).expect(200);
      const page = res.body as ClinicalRecordPage;
      expect(page).toMatchObject({
        patient: { id: lucia, firstName: 'Lucía', lastName: 'Paredes' },
        area: 'Psicología',
        therapistName: 'Ana Gómez',
        openedAt: '2025-03-10',
        closedAt: null,
        evolutionCount: 12, // the draft doesn't count
        diagnosis: { status: 'PRESUMPTIVE', text: 'Trastorno de ansiedad' },
        isTreatingTherapist: true,
        canAddNote: true,
        canViewActivity: false,
        hasMore: true,
      });
      expect(page.evolutions).toHaveLength(10);
      const [first] = page.evolutions;
      expect(first).toMatchObject({
        sessionDate: daysAgo(23),
        modality: 'IN_PERSON',
        signerName: 'Ana Gómez',
        licenseNumber: '12.345',
        // The empty section is left out.
        sections: [{ title: 'Objetivos de la sesión', text: 'Objetivo 0' }],
      });
      expect(first!.notes.map((n) => n.text)).toEqual([
        'Primera nota',
        'Segunda nota',
      ]);
      expect(page.evolutions[1]!.sessionDate).toBe(daysAgo(30));
    });

    it('"Ver más evoluciones" brings the rest (criterion 7)', async () => {
      const first = (
        await get(`/clinical-records/${luciaRecord}`, therapist).expect(200)
      ).body as ClinicalRecordPage;
      const last = first.evolutions.at(-1)!;
      const res = await get(
        `/clinical-records/${luciaRecord}/evolutions?after=${last.id}`,
        therapist,
      ).expect(200);
      const more = res.body as EvolutionsPage;
      expect(more.hasMore).toBe(false);
      expect(more.evolutions.map((e) => e.sessionDate)).toEqual([
        daysAgo(23 + 7 * 10),
        daysAgo(23 + 7 * 11),
      ]);
    });

    it('Dirección reads it without the therapist actions (criterion 3)', async () => {
      const res = await get(
        `/clinical-records/${luciaRecord}`,
        director,
      ).expect(200);
      expect(res.body).toMatchObject({
        isTreatingTherapist: false,
        canAddNote: false,
        canViewActivity: true,
      });
      expect(JSON.stringify(res.body)).not.toContain('Borrador');
    });

    it('filters by period (criterion 4)', async () => {
      const path = `/clinical-records/${otherAreaRecord}`;
      const page = (await get(path, other).expect(200))
        .body as ClinicalRecordPage;
      const year = Number(daysAgo(400).slice(0, 4));
      expect(page.evolutionYears).toEqual([year]);
      const count = async (period: string) =>
        (
          (await get(`${path}/evolutions?period=${period}`, other).expect(200))
            .body as EvolutionsPage
        ).evolutions.length;
      expect(await count(String(year))).toBe(1);
      expect(await count(String(year - 1))).toBe(0);
      expect(await count('last_3_months')).toBe(0);
      expect(await count('last_12_months')).toBe(0);
      await get(`${path}/evolutions?period=nope`, other).expect(400);
    });

    it('"Ver más" keeps the period', async () => {
      const path = `/clinical-records/${luciaRecord}/evolutions?period=last_12_months`;
      const first = (await get(path, therapist).expect(200))
        .body as EvolutionsPage;
      expect(first.hasMore).toBe(true);
      const next = (
        await get(
          `${path}&after=${first.evolutions.at(-1)!.id}`,
          therapist,
        ).expect(200)
      ).body as EvolutionsPage;
      expect(next.evolutions).toHaveLength(2);
      expect(next.hasMore).toBe(false);
    });

    it('anyone else gets 403, and every opening is logged (criterion 10)', async () => {
      const res = await get(`/clinical-records/${luciaRecord}`, other).expect(
        403,
      );
      expect(res.body).toMatchObject({ code: 'RECORD_FORBIDDEN' });
      await get(
        `/clinical-records/${luciaRecord}/evolutions?after=${luciaRecord}`,
        other,
      ).expect(403);
      await get(`/clinical-records/${luciaRecord}`, secretary).expect(403);
      // Coordinación keeps records.view_all until the center decides: it
      // reads, but changes nothing.
      const read = await get(
        `/clinical-records/${luciaRecord}`,
        coordinator,
      ).expect(200);
      expect(read.body).toMatchObject({ canClose: false, canReopen: false });
      await get(`/clinical-records/${luciaRecord}`, admissions).expect(403);

      const logs = await prisma.activityLog.findMany({
        where: {
          action: {
            in: ['clinical_record_viewed', 'clinical_record_evolutions_viewed'],
          },
          entityId: luciaRecord,
        },
        orderBy: { occurredAt: 'desc' },
        take: 5,
        include: { actor: { select: { user: { select: { email: true } } } } },
      });
      expect(
        logs.map((l) => [l.actor?.user?.email, l.action, l.outcome]),
      ).toEqual([
        [ADMISSIONS, 'clinical_record_viewed', 'denied'],
        [COORDINATOR, 'clinical_record_viewed', 'success'],
        [SECRETARY, 'clinical_record_viewed', 'denied'],
        [OTHER_THERAPIST, 'clinical_record_evolutions_viewed', 'denied'],
        [OTHER_THERAPIST, 'clinical_record_viewed', 'denied'],
      ]);
      expect(logs[0]).toMatchObject({
        patientId: lucia,
        clinicalRecordId: luciaRecord,
        actorRole: 'Admisión',
      });
    });

    it('only a signed evolution of the record works as "after"', async () => {
      const draft = await prisma.evolution.findFirstOrThrow({
        where: { clinicalRecordId: luciaRecord, signatureId: null },
      });
      const elsewhere = await prisma.evolution.findFirstOrThrow({
        where: {
          clinicalRecordId: { not: luciaRecord },
          signatureId: { not: null },
        },
      });
      for (const after of [draft.id, elsewhere.id]) {
        await get(
          `/clinical-records/${luciaRecord}/evolutions?after=${after}`,
          therapist,
        ).expect(404);
      }
    });

    it('reading evolutions without opening the record is logged too', async () => {
      const where = {
        action: 'clinical_record_evolutions_viewed',
        clinicalRecordId: luciaRecord,
        outcome: 'success' as const,
      };
      const before = await prisma.activityLog.count({ where });
      await get(
        `/clinical-records/${luciaRecord}/evolutions`,
        therapist,
      ).expect(200);
      expect(await prisma.activityLog.count({ where })).toBe(before + 1);
    });

    it('a signed evolution can’t be changed, not even from the database (criterion 9)', async () => {
      const evolution = await prisma.evolution.findFirstOrThrow({
        where: { clinicalRecordId: luciaRecord, signatureId: { not: null } },
        include: { sections: true },
      });
      await expect(
        prisma.evolution.update({
          where: { id: evolution.id },
          data: { modality: 'VIRTUAL' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.evolutionSection.update({
          where: { id: evolution.sections[0]!.id },
          data: { text: 'cambiado' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.evolution.delete({ where: { id: evolution.id } }),
      ).rejects.toThrow();
    });
  });

  describe('rules kept by the database', () => {
    it('nothing is physically deleted, drafts included (ADR-005)', async () => {
      const draft = await prisma.evolution.findFirstOrThrow({
        where: { clinicalRecordId: luciaRecord, signatureId: null },
      });
      const document = await prisma.document.findFirstOrThrow({
        where: { patientId: lucia },
      });
      const blocked = /can.*t be changed/;
      for (const [table, id] of [
        ['evolution', draft.id],
        ['document', document.id],
        ['clinical_record', luciaRecord],
        ['patient', lucia],
      ] as const) {
        await expect(
          prisma.$executeRawUnsafe(
            `DELETE FROM "${table}" WHERE "id" = '${id}'`,
          ),
        ).rejects.toThrow(blocked);
      }
    });

    it('one open record per patient and area (HU-57), closed ones apart', async () => {
      const again = (closed?: { on: string; reason: string }) =>
        createRecord(prisma, {
          patientId: lucia,
          therapistId: bruno.userId,
          areaId: psyId,
          openedAt: '2024-01-01',
          ...(closed ? { closed } : {}),
        });
      await expect(again()).rejects.toMatchObject({ code: 'P2002' });
      await expect(
        again({ on: '2024-06-01', reason: 'Cambio de terapeuta' }),
      ).resolves.toBeTruthy();
    });

    it('one draft per record (HU-25)', async () => {
      await expect(
        createEvolution(prisma, {
          clinicalRecordId: luciaRecord,
          signer: ana,
          sessionDate: daysAgo(0),
          modality: 'VIRTUAL',
          sections: [],
          unsigned: true,
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('one person per DNI', async () => {
      await expect(
        createPatient(prisma, {
          firstName: 'Otra',
          lastName: 'Persona',
          nationalId,
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('a diagnosis is never changed (HU-60); a closure only to reopen it (HU-59)', async () => {
      const diagnosis = await prisma.diagnosis.findFirstOrThrow({
        where: { clinicalRecordId: luciaRecord },
      });
      await expect(
        prisma.diagnosis.update({
          where: { id: diagnosis.id },
          data: { text: 'otro' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.diagnosis.delete({ where: { id: diagnosis.id } }),
      ).rejects.toThrow();

      const closure = await prisma.clinicalRecordClosure.findFirstOrThrow({
        where: { clinicalRecord: { patientId: closedPatient } },
      });
      const change = (data: { reason?: string; reopenedAt?: Date }) =>
        prisma.clinicalRecordClosure.update({
          where: { id: closure.id },
          data,
        });
      await expect(change({ reason: 'otro' })).rejects.toThrow();
      await change({ reopenedAt: new Date() });
      await expect(change({ reopenedAt: new Date() })).rejects.toThrow();
    });
  });
});
