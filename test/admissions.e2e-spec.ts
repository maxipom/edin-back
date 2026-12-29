import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  type AdmissionInput,
  CONTACT_VALUES,
  createAdmission,
} from '../prisma/admission-fixtures.js';
import type { Signer } from '../prisma/clinical-fixtures.js';
import type {
  AdmissionList,
  AdmissionOptions,
} from '../src/admissions/admissions-list.service.js';
import type { AreaTherapists } from '../src/clinical-records/area-therapists.js';
import type {
  AdmissionPage,
  SavedSection,
} from '../src/admissions/admissions.service.js';
import type { QuestionField } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { as, daysAgo, prepareTherapist } from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users: e2e-adm-*; every
// test creates its own admissions, with a last name nobody else has.
const ADMISSIONS = 'e2e-adm-admissions@edin.test';
const COLLEAGUE = 'e2e-adm-colleague@edin.test';
const DIRECTOR = 'e2e-adm-director@edin.test';
const THERAPIST = 'e2e-adm-therapist@edin.test';
const DISABLED = 'e2e-adm-disabled@edin.test';

/** Letters only: a DNI search must not find it. */
const uniqueName = () =>
  `Lucía ${randomUUID().replace(/[^a-f]/g, '')}${String(randomInt(1e9)).replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!)}`;
const uniqueDni = () => String(randomInt(10_000_000, 99_999_999));

describe('Admisiones (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ids: Record<'admissions' | 'colleague' | 'disabled', string>;
  let ana: Signer;
  let psyId: string;
  let admissions: ReturnType<typeof as>;
  let colleague: ReturnType<typeof as>;
  let director: ReturnType<typeof as>;
  let therapist: ReturnType<typeof as>;
  let cookie: string;

  const put = (path: string, body: object) =>
    request(app.getHttpServer()).put(path).set('Cookie', cookie).send(body);

  /** In progress and with everything needed to assign, unless told otherwise. */
  const prepare = (input: Partial<AdmissionInput> = {}) =>
    createAdmission(prisma, {
      fullName: uniqueName(),
      admittedOn: daysAgo(5),
      inChargeId: ids.admissions,
      ...input,
      values: { ...CONTACT_VALUES, NATIONAL_ID: uniqueDni(), ...input.values },
    });
  const blank = (input: Partial<AdmissionInput> = {}) =>
    createAdmission(prisma, {
      fullName: uniqueName(),
      admittedOn: daysAgo(5),
      inChargeId: ids.admissions,
      ...input,
    });
  const pageOf = async (id: string, who = admissions) =>
    (await who.get(`/admissions/${id}`).expect(200)).body as AdmissionPage;

  /** Saves values by field, in the section that has them. */
  const save = async (
    id: string,
    values: Partial<Record<QuestionField, string | null>>,
    extra: object = {},
  ) => {
    const page = await pageOf(id);
    const fields = Object.keys(values) as QuestionField[];
    const section = page.sections.find((s) =>
      s.questions.some((q) => q.field === fields[0]),
    )!;
    return put(`/admissions/${id}/sections/${section.id}`, {
      answers: fields.map((field) => ({
        questionId: section.questions.find((q) => q.field === field)!.id,
        entry: 0,
        value: values[field],
      })),
      ...extra,
    });
  };
  const valueIn = (page: AdmissionPage, field: QuestionField, entry = 0) => {
    const section = page.sections.find((s) =>
      s.questions.some((q) => q.field === field),
    )!;
    const { id } = section.questions.find((q) => q.field === field)!;
    return section.answers.find((a) => a.questionId === id && a.entry === entry)
      ?.value;
  };
  const search = async (body: object, who = admissions) =>
    (await who.post('/admissions/search', body).expect(200))
      .body as AdmissionList;
  const assignTo = (id: string, who = admissions) =>
    who.post(`/admissions/${id}/assign`, {
      areaId: psyId,
      therapistId: ana.userId,
    });

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    const names = (firstName: string) => ({ firstName, lastName: 'Admite' });
    const me = await prepareMember(
      prisma,
      ADMISSIONS,
      ['Admisión'],
      names('Inés'),
    );
    const other = await prepareMember(
      prisma,
      COLLEAGUE,
      ['Admisión'],
      names('Clara'),
    );
    const gone = await prepareMember(prisma, DISABLED, ['Admisión'], {
      ...names('Laura'),
      status: 'DISABLED',
    });
    await prepareMember(prisma, DIRECTOR, ['Dirección'], names('Sofía'));
    ids = { admissions: me.id, colleague: other.id, disabled: gone.id };
    ana = await prepareTherapist(prisma, THERAPIST, 'Ana', '12.345');
    psyId = (
      await prisma.area.findUniqueOrThrow({ where: { name: 'Psicología' } })
    ).id;
    await prisma.userArea.upsert({
      where: { userId_areaId: { userId: ana.userId, areaId: psyId } },
      update: {},
      create: { userId: ana.userId, areaId: psyId },
    });
    cookie = await login(app, ADMISSIONS);
    admissions = as(app, cookie);
    colleague = as(app, await login(app, COLLEAGUE));
    director = as(app, await login(app, DIRECTOR));
    therapist = as(app, await login(app, THERAPIST));
  });

  afterAll(async () => {
    await app.close();
  });

  it('Admisión starts there; a therapist has no access, and it is logged', async () => {
    const me = await admissions.get('/auth/me').expect(200);
    expect(me.body).toMatchObject({ user: { homePath: '/admissions' } });
    const { id } = await blank();
    await therapist.get(`/admissions/${id}`).expect(403);
    await therapist
      .post('/admissions/search', { tab: 'IN_PROGRESS' })
      .expect(403);
    await vi.waitFor(async () => {
      const denied = await prisma.activityLog.count({
        where: { entityId: id, outcome: 'denied', actorId: ana.personId },
      });
      expect(denied).toBe(1);
    });
  });

  describe('HU-14 · Registrar admisión', () => {
    const body = () => ({
      form: 'ADULT',
      judicial: false,
      fullName: uniqueName(),
      birthDate: '1992-03-01',
      modality: 'IN_PERSON',
      inChargeId: ids.admissions,
    });

    it('creates it with the name loaded, and logs it (criteria 1, 3, 11)', async () => {
      const input = body();
      const res = await admissions.post('/admissions', input).expect(201);
      const { id } = res.body as { id: string };
      const page = await pageOf(id);
      expect(page).toMatchObject({
        name: input.fullName,
        state: 'IN_PROGRESS',
        form: 'ADULT',
        admittedOn: daysAgo(0),
        inChargeName: 'Inés Admite',
        ready: false,
        missingValues: 7,
        canAssign: true,
      });
      expect(page.age).toBeGreaterThan(30);
      expect(page.sections.map((s) => [s.title, s.group]).slice(0, 3)).toEqual([
        ['Datos principales', null],
        ['Más datos personales', 'PERSONAL'],
        ['Red vincular', 'PERSONAL'],
      ]);
      // DNI, phone, address, reason and 3 of the contact.
      expect(page.sections[0]!.status).toEqual({ missing: 7, started: true });
      expect(page.sections[1]!.status).toEqual({ missing: 0, started: false });
      const actions = await prisma.activityLog.findMany({
        where: { entityId: id },
        orderBy: { occurredAt: 'asc' },
      });
      expect(actions.map((a) => a.action)).toEqual([
        'admission_created',
        'admission_viewed',
      ]);
      expect(actions[0]!.actorRole).toBe('Admisión');
    });

    it('says what is missing or wrong (criterion 2)', async () => {
      const empty = await admissions.post('/admissions', {}).expect(400);
      expect(empty.body).toMatchObject({
        fields: {
          form: 'REQUIRED',
          fullName: 'REQUIRED',
          birthDate: 'REQUIRED',
        },
      });
      const wrong = await admissions
        .post('/admissions', {
          ...body(),
          fullName: 'Lucía',
          birthDate: daysAgo(-1),
          inChargeId: ana.userId,
        })
        .expect(400);
      expect(wrong.body).toMatchObject({
        fields: { fullName: 'REQUIRED', birthDate: 'FUTURE' },
      });
      // A therapist can't be in charge.
      const inCharge = await admissions
        .post('/admissions', { ...body(), inChargeId: ana.userId })
        .expect(400);
      expect(inCharge.body).toMatchObject({
        fields: { inChargeId: 'INVALID' },
      });
    });

    it('warns about an admission in progress with that name (criterion 2)', async () => {
      const { fullName } = await blank();
      const same = await admissions
        .post('/admissions/name-check', { fullName: fullName.toUpperCase() })
        .expect(200);
      expect(same.body).toEqual({
        existing: { name: fullName, admittedOn: daysAgo(5) },
      });
      const other = await admissions
        .post('/admissions/name-check', { fullName: uniqueName() })
        .expect(200);
      expect(other.body).toEqual({ existing: null });
    });

    it('saves a section with data missing, and keeps the history (criteria 6, 8)', async () => {
      const { id } = await blank();
      const dni = uniqueDni();
      const first = await save(id, {
        NATIONAL_ID: `${dni.slice(0, 2)}.${dni.slice(2, 5)}.${dni.slice(5)}`,
        BIRTH_DATE: '1992-03-01',
      });
      expect(first.status).toBe(200);
      const saved = (first.body as SavedSection).admission;
      expect(valueIn(saved, 'NATIONAL_ID')).toBe(dni);
      expect(saved.age).toBeGreaterThan(30);
      expect(saved.sections[0]!.status).toEqual({ missing: 6, started: true });

      await save(id, { REASON: 'Primera versión' });
      await save(id, { REASON: 'Segunda versión' });
      // The same value isn't another version.
      await save(id, { REASON: 'Segunda versión' });
      expect(valueIn(await pageOf(id), 'REASON')).toBe('Segunda versión');
      const versions = await prisma.admissionAnswer.findMany({
        where: { admissionId: id, question: { field: 'REASON' } },
      });
      expect(versions).toHaveLength(2);
      const logs = await prisma.activityLog.findMany({
        where: { entityId: id, action: 'admission_section_saved' },
      });
      expect(logs).toHaveLength(4);
      expect(JSON.stringify(logs)).not.toContain('versión');
    });

    it('marks malformed data and saves nothing (criterion 8)', async () => {
      const { id } = await blank();
      const res = await save(id, { NATIONAL_ID: '30A', PHONE: '11 5555-1234' });
      expect(res.status).toBe(400);
      expect(Object.values((res.body as { fields: object }).fields)).toEqual([
        'INVALID',
      ]);
      expect(valueIn(await pageOf(id), 'PHONE')).toBeUndefined();
    });

    it('"Persona judicializada" adds its section, required (criteria 8, 9.b)', async () => {
      const { id } = await prepare();
      expect((await pageOf(id)).ready).toBe(true);
      const on = await save(id, { JUDICIAL: 'true' });
      const page = (on.body as SavedSection).admission;
      expect(page).toMatchObject({ ready: false, missingValues: 3 });
      expect(page.sections[1]).toMatchObject({
        title: 'Datos judiciales',
        required: true,
      });
      const off = await save(id, { JUDICIAL: 'false' });
      expect((off.body as SavedSection).admission.ready).toBe(true);
    });

    it('Infantojuvenil needs a guardian (criterion 8)', async () => {
      const { id } = await prepare({
        form: 'CHILD',
        values: { GUARDIAN_NAME: [] },
      });
      const page = await pageOf(id);
      expect(page.ready).toBe(false);
      expect(page.sections[0]!.status.missing).toBe(1);
      const res = await save(id, { GUARDIAN_NAME: 'Marta Paredes' });
      expect((res.body as SavedSection).admission.ready).toBe(true);
    });

    it('the guardian can also be the emergency contact (criterion 8)', async () => {
      const res = await admissions
        .post('/admissions', { ...body(), form: 'CHILD' })
        .expect(201);
      const { id } = res.body as { id: string };
      const created = await pageOf(id);
      // Ticked at the start: it doesn't ask for another contact.
      expect(valueIn(created, 'GUARDIAN_IS_CONTACT')).toBe('true');
      // DNI, address, reason and 3 of the guardian.
      expect(created.missingValues).toBe(6);
      const saved = await save(id, {
        NATIONAL_ID: uniqueDni(),
        ADDRESS: 'Mitre 10',
        PROVINCE: 'Buenos Aires',
        REASON: 'Dificultades en la escuela',
        GUARDIAN_NAME: 'Marta Paredes',
        GUARDIAN_RELATIONSHIP: 'madre',
        GUARDIAN_PHONE: '11 5555-9876',
        GUARDIAN_NATIONAL_ID: '20.111.222',
      });
      const { admission } = saved.body as SavedSection;
      expect(admission.ready).toBe(true);
      expect(valueIn(admission, 'GUARDIAN_NATIONAL_ID')).toBe('20111222');
      await assignTo(id).expect(204);
      const { started } = await pageOf(id, director);
      const patient = await therapist
        .get(`/patients/${started!.patientId}`)
        .expect(200);
      expect(patient.body).toMatchObject({
        address: 'Mitre 10, Buenos Aires',
        emergencyContact: {
          name: 'Marta Paredes',
          relationship: 'madre',
          phone: '11 5555-9876',
        },
      });
    });

    it('a form asks about the contact in the section of the guardian', async () => {
      // What is missing is counted section by section (requiredSlots()).
      const apart = await prisma.formSection.count({
        where: {
          questions: { some: { group: 'EMERGENCY_CONTACT', required: true } },
          NOT: { questions: { some: { field: 'GUARDIAN_IS_CONTACT' } } },
          template: {
            sections: {
              some: { questions: { some: { field: 'GUARDIAN_IS_CONTACT' } } },
            },
          },
        },
      });
      expect(apart).toBe(0);
    });

    it('lists take only their options, one row per ticked box', async () => {
      const { id } = await blank({ form: 'CHILD' });
      const page = await pageOf(id);
      const section = page.sections.find(
        (s) => s.title === 'Emociones y conducta',
      )!;
      const list = section.questions.find((q) => q.type === 'CHOICES')!;
      expect(list.options).toHaveLength(10);
      const tick = (entry: number, value: string | null) =>
        put(`/admissions/${id}/sections/${section.id}`, {
          answers: [{ questionId: list.id, entry, value }],
        });
      expect((await tick(9, 'true')).status).toBe(200);
      expect((await tick(10, 'true')).status).toBe(400);
      expect((await tick(0, 'sí')).status).toBe(400);
      const saved = (await tick(2, 'true')).body as SavedSection;
      const answers = saved.admission.sections.find(
        (s) => s.id === section.id,
      )!.answers;
      expect(answers.map((a) => a.entry)).toEqual([2, 9]);
      expect((await save(id, { PROVINCE: 'Roma' })).status).toBe(400);
    });

    it('two people in the same section keep each other’s fields', async () => {
      const { id } = await blank();
      await Promise.all([
        save(id, { PHONE: '11 5555-1234' }),
        save(id, { CITY: 'CABA' }),
      ]);
      const page = await pageOf(id);
      expect(valueIn(page, 'PHONE')).toBe('11 5555-1234');
      expect(valueIn(page, 'CITY')).toBe('CABA');
    });

    it('the database keeps every answer', async () => {
      const { id } = await prepare();
      const answers = prisma.admissionAnswer;
      await expect(
        answers.updateMany({
          where: { admissionId: id },
          data: { value: 'x' },
        }),
      ).rejects.toThrow();
      await expect(
        answers.deleteMany({ where: { admissionId: id } }),
      ).rejects.toThrow();
    });
  });

  describe('HU-62 · Persona que ya está en EDIN', () => {
    it('asks, and fills only what is blank (criteria 1 to 5)', async () => {
      const NATIONAL_ID = uniqueDni();
      const before = await prepare({
        values: { NATIONAL_ID, REASON: 'Lo de antes' },
        closed: {
          at: new Date(),
          reason: 'No respondió',
          byId: ids.colleague,
        },
      });
      const { id } = await blank({ values: { PHONE: '11 4444-0000' } });
      const asked = await save(id, { NATIONAL_ID });
      expect(asked.status).toBe(409);
      expect(asked.body).toEqual({
        statusCode: 409,
        code: 'KNOWN_PERSON',
        name: before.fullName,
        nationalId: NATIONAL_ID,
        previousAdmission: { id: before.id, admittedOn: daysAgo(5) },
      });
      expect(valueIn(await pageOf(id), 'NATIONAL_ID')).toBeUndefined();

      const used = await save(id, { NATIONAL_ID }, { useKnownPerson: true });
      const page = (used.body as SavedSection).admission;
      expect(valueIn(page, 'PHONE')).toBe('11 4444-0000');
      expect(valueIn(page, 'ADDRESS')).toBe('Av. Siempreviva 742');
      expect(valueIn(page, 'CONTACT_NAME')).toBe('Marta Paredes');
      // What they said in the interview isn't brought.
      expect(valueIn(page, 'REASON')).toBeUndefined();
      // It doesn't ask again.
      expect((await save(id, { CITY: 'Quilmes' })).status).toBe(200);
      const logged = await prisma.activityLog.count({
        where: { entityId: id, action: 'known_person_used' },
      });
      expect(logged).toBe(1);
    });

    it('a DNI of another admission in progress stays out (criterion 7)', async () => {
      const NATIONAL_ID = uniqueDni();
      const other = await prepare({ values: { NATIONAL_ID } });
      const { id } = await blank();
      const res = await save(id, { NATIONAL_ID, CITY: 'CABA' });
      expect(res.status).toBe(200);
      const { admission, duplicate } = res.body as SavedSection;
      expect(duplicate).toEqual({
        admissionId: other.id,
        name: other.fullName,
        admittedOn: daysAgo(5),
      });
      expect(valueIn(admission, 'NATIONAL_ID')).toBeUndefined();
      expect(valueIn(admission, 'CITY')).toBe('CABA');
    });

    it('the same DNI in two admissions at once: only one keeps it', async () => {
      const NATIONAL_ID = uniqueDni();
      const [a, b] = await Promise.all([blank(), blank()]);
      const results = await Promise.all([
        save(a.id, { NATIONAL_ID }),
        save(b.id, { NATIONAL_ID }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const duplicates = results.filter(
        (r) => (r.body as SavedSection).duplicate !== null,
      );
      expect(duplicates).toHaveLength(1);
    });
  });

  describe('HU-15 · Consultar admisiones', () => {
    it('ready first, then the oldest; finds by name or DNI (criteria 4, 6)', async () => {
      const last = uniqueName().split(' ')[1]!;
      const NATIONAL_ID = uniqueDni();
      const newer = await blank({
        fullName: `Íñigo ${last}`,
        admittedOn: daysAgo(2),
        values: { REASON: 'Consulta por angustia', JUDICIAL: 'true' },
      });
      const older = await blank({
        fullName: `Rosa ${last}`,
        admittedOn: daysAgo(9),
        form: 'CHILD',
        inChargeId: ids.colleague,
      });
      const ready = await prepare({
        fullName: `Zoe ${last}`,
        admittedOn: daysAgo(1),
        values: { NATIONAL_ID },
      });
      const all = await search({ tab: 'IN_PROGRESS', q: last });
      expect(all.rows.map((r) => r.id)).toEqual([ready.id, older.id, newer.id]);
      expect(all.counts).toEqual({ IN_PROGRESS: 3, STARTED: 0, CLOSED: 0 });
      expect(all.rows[2]).toMatchObject({
        reason: 'Consulta por angustia',
        judicial: true,
        inChargeName: 'Inés Admite',
        ready: false,
        missingValues: 10,
      });

      const found = async (filter: object) =>
        (await search({ tab: 'IN_PROGRESS', ...filter })).rows.map((r) => r.id);
      expect(await found({ q: `${last.toUpperCase()} inigo` })).toEqual([
        newer.id,
      ]);
      expect(
        await found({
          q: `${NATIONAL_ID.slice(0, 2)}.${NATIONAL_ID.slice(2, 5)}.${NATIONAL_ID.slice(5)}`,
        }),
      ).toEqual([ready.id]);
      expect(await found({ q: last, form: 'CHILD' })).toEqual([older.id]);
      expect(await found({ q: last, form: 'JUDICIAL' })).toEqual([newer.id]);
      expect(await found({ q: last, inChargeId: ids.colleague })).toEqual([
        older.id,
      ]);

      // "Ordenar por".
      expect(await found({ q: last, sort: 'OLDEST' })).toEqual(
        all.rows
          .toSorted((a, b) => a.admittedOn.localeCompare(b.admittedOn))
          .map((r) => r.id),
      );
      const names = (
        await search({ tab: 'IN_PROGRESS', q: last, sort: 'NAME' })
      ).rows.map((r) => r.name);
      expect(names).toEqual(names.toSorted((a, b) => a.localeCompare(b, 'es')));
      // One page is enough for the three.
      const beyond = await search({ tab: 'IN_PROGRESS', q: last, page: 9 });
      expect(beyond).toMatchObject({ page: 1, pageSize: 10 });
      expect(beyond.rows).toHaveLength(3);
      const larger = { tab: 'IN_PROGRESS', q: last, pageSize: 50 };
      expect((await search(larger)).pageSize).toBe(50);
      await admissions
        .post('/admissions/search', { ...larger, pageSize: 5000 })
        .expect(400);
    });

    it('offers who can be in charge', async () => {
      const { inCharge, filterInCharge } = (
        await admissions.get('/admissions/options').expect(200)
      ).body as AdmissionOptions;
      const has = (list: { id: string }[], id: string) =>
        list.some((p) => p.id === id);
      expect(has(inCharge, ids.admissions)).toBe(true);
      expect(has(inCharge, ana.userId)).toBe(false);
      expect(has(inCharge, ids.disabled)).toBe(false);
      await blank({ inChargeId: ids.disabled });
      const later = (await admissions.get('/admissions/options').expect(200))
        .body as AdmissionOptions;
      expect(has(later.filterInCharge, ids.disabled)).toBe(true);
      expect(filterInCharge.length).toBeGreaterThan(0);
    });
  });

  describe('HU-17 · Asignar terapeuta', () => {
    it('offers the active therapists of each area (criteria 2, 3)', async () => {
      const areas = (
        await admissions.get('/admissions/assignment-options').expect(200)
      ).body as AreaTherapists[];
      const psy = areas.find((a) => a.id === psyId)!;
      expect(psy.therapists.find((t) => t.id === ana.userId)).toMatchObject({
        firstName: 'Ana',
        lastName: 'Prueba',
      });
      const loads = psy.therapists.map((t) => t.patients);
      expect(loads).toEqual([...loads].sort((a, b) => a - b));
    });

    it('creates the patient, opens the record and freezes the admission (criteria 5 to 9)', async () => {
      const admission = await prepare({
        values: {
          PREFERRED_NAME: 'Lu',
          HEALTH_INSURANCE: 'OSDE',
          CONTACT_NAME: ['Marta Paredes', 'Raúl'],
          CONTACT_RELATIONSHIP: ['madre'],
          CONTACT_PHONE: ['11 5555-9876', '11 5555-1111'],
        },
      });
      await assignTo(admission.id).expect(204);
      const page = await pageOf(admission.id);
      expect(page).toMatchObject({
        state: 'STARTED',
        started: {
          area: 'Psicología',
          therapistName: 'Ana Prueba',
          on: daysAgo(0),
          // Admisión has no access to the patient's page.
          patientId: null,
        },
      });
      const seen = await pageOf(admission.id, director);
      const patientId = seen.started!.patientId!;
      const patient = await therapist.get(`/patients/${patientId}`).expect(200);
      expect(patient.body).toMatchObject({
        firstName: 'Lu',
        nationalId: admission.nationalId,
        healthInsurance: 'OSDE',
        address: 'Av. Siempreviva 742, CABA',
        emergencyContact: {
          name: 'Marta Paredes',
          relationship: 'madre',
          phone: '11 5555-9876',
        },
        clinicalRecords: [{ area: 'Psicología', therapistName: 'Ana Prueba' }],
      });

      const log = await prisma.activityLog.findFirstOrThrow({
        where: { entityId: admission.id, action: 'patient_assigned' },
      });
      expect(log).toMatchObject({
        patientId,
        details: 'Psicología · Ana Prueba',
      });
      expect(log.clinicalRecordId).not.toBeNull();

      const again = await assignTo(admission.id, colleague).expect(409);
      expect(again.body).toMatchObject({
        code: 'ADMISSION_CHANGED',
        state: 'STARTED',
        byName: 'Inés Admite',
      });
      expect((await save(admission.id, { CITY: 'Quilmes' })).status).toBe(409);
      const started = await search({ tab: 'STARTED', q: admission.fullName });
      expect(started.rows[0]).toMatchObject({
        id: admission.id,
        started: { area: 'Psicología', patientId: null },
      });
    });

    it('two people at once: one assigns, the other learns it (criterion 7)', async () => {
      const { id } = await prepare();
      const results = await Promise.all([
        assignTo(id),
        assignTo(id, colleague),
      ]);
      expect(new Set(results.map((r) => r.status))).toEqual(
        new Set([204, 409]),
      );
    });

    it('a slow database does not cancel it at 5 s', async () => {
      const { id } = await prepare();
      // The time waiting for the row counts too.
      const slow = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM admission WHERE id = ${id}::uuid FOR UPDATE`;
          await tx.$executeRaw`SELECT pg_sleep(5.5)`;
        },
        { timeout: 10_000 },
      );
      await assignTo(id).expect(204);
      await slow;
    }, 20_000);

    it('needs the required sections and a therapist of the area', async () => {
      const incomplete = await blank();
      const res = await assignTo(incomplete.id).expect(409);
      expect(res.body).toMatchObject({ code: 'NOT_READY' });
      const { id } = await prepare();
      const other = await prisma.area.findUniqueOrThrow({
        where: { name: 'Neurocognitiva' },
      });
      const wrong = await admissions
        .post(`/admissions/${id}/assign`, {
          areaId: other.id,
          therapistId: ana.userId,
        })
        .expect(409);
      expect(wrong.body).toMatchObject({ code: 'THERAPIST_UNAVAILABLE' });
      const empty = await admissions
        .post(`/admissions/${id}/assign`, {})
        .expect(400);
      expect(empty.body).toMatchObject({
        fields: { areaId: 'REQUIRED', therapistId: 'REQUIRED' },
      });
      expect((await pageOf(id)).state).toBe('IN_PROGRESS');
    });

    it('someone who already is a patient: same patient, one record per area (criterion 11)', async () => {
      const NATIONAL_ID = uniqueDni();
      const fullName = uniqueName();
      const first = await prepare({ fullName, values: { NATIONAL_ID } });
      await assignTo(first.id).expect(204);

      // A second one, loaded without passing through "Usar sus datos".
      const second = await prepare({
        fullName,
        values: { NATIONAL_ID, PHONE: '11 4444-0000' },
      });
      const asked = await assignTo(second.id).expect(409);
      expect(asked.body).toEqual({
        statusCode: 409,
        code: 'KNOWN_PERSON',
        name: fullName,
        nationalId: NATIONAL_ID,
        previousAdmission: null,
      });
      await save(second.id, { NATIONAL_ID }, { useKnownPerson: true });

      const taken = await assignTo(second.id).expect(409);
      expect(taken.body).toEqual({ statusCode: 409, code: 'AREA_TAKEN' });
      const told = await assignTo(second.id, director).expect(409);
      expect(told.body).toMatchObject({
        code: 'AREA_TAKEN',
        area: 'Psicología',
        therapistName: 'Ana Prueba',
      });
      // Nothing was left half done.
      const person = await prisma.person.findUniqueOrThrow({
        where: { nationalId: NATIONAL_ID },
        include: { patient: { include: { clinicalRecords: true } } },
      });
      expect(person.phone).toBe('11 5555-1234');

      await prisma.clinicalRecord.updateMany({
        where: { patientId: person.patient!.id },
        data: { closedAt: new Date() },
      });
      await assignTo(second.id).expect(204);
      const after = await prisma.patient.findUniqueOrThrow({
        where: { personId: person.id },
        include: { person: true, clinicalRecords: true, contacts: true },
      });
      expect(after.id).toBe(person.patient!.id);
      expect(after.person.phone).toBe('11 4444-0000');
      expect(after.clinicalRecords).toHaveLength(2);
      expect(after.contacts.filter((c) => c.active)).toHaveLength(1);
      expect(after.contacts).toHaveLength(2);
    });
  });

  describe('HU-18 y HU-19 · Cerrar y reactivar', () => {
    it('closes with a reason that is not logged, and reactivates as it was', async () => {
      const { id, fullName } = await prepare();
      const path = `/admissions/${id}`;
      const empty = await admissions
        .post(`${path}/close`, { reason: ' ' })
        .expect(400);
      expect(empty.body).toMatchObject({ fields: { reason: 'REQUIRED' } });
      await admissions
        .post(`${path}/close`, { reason: 'Prefiere esperar' })
        .expect(204);
      const again = await colleague
        .post(`${path}/close`, { reason: 'Otro' })
        .expect(409);
      expect(again.body).toMatchObject({
        code: 'ADMISSION_CHANGED',
        state: 'CLOSED',
        byName: 'Inés Admite',
      });
      await assignTo(id).expect(409);
      const { rows } = await search({ tab: 'CLOSED', q: fullName });
      expect(rows[0]!.closed).toEqual({
        reason: 'Prefiere esperar',
        byName: 'Inés Admite',
        on: daysAgo(0),
      });

      await colleague.post(`${path}/reactivate`).expect(204);
      const page = await pageOf(id);
      expect(page).toMatchObject({
        state: 'IN_PROGRESS',
        ready: true,
        inChargeName: 'Inés Admite',
        closures: [
          {
            reason: 'Prefiere esperar',
            closedByName: 'Inés Admite',
            reactivatedByName: 'Clara Admite',
            reactivatedAt: daysAgo(0),
          },
        ],
      });
      const twice = await colleague.post(`${path}/reactivate`).expect(409);
      expect(twice.body).toMatchObject({ code: 'ALREADY_OPEN' });
      // A second closure is another row.
      await admissions
        .post(`${path}/close`, { reason: 'No respondió' })
        .expect(204);
      expect((await pageOf(id)).closures).toHaveLength(2);

      const logs = await prisma.activityLog.findMany({
        where: { entityId: id },
      });
      const actions = logs.map((l) => l.action);
      expect(actions).toContain('admission_closed');
      expect(actions).toContain('admission_reactivated');
      expect(JSON.stringify(logs)).not.toContain('esperar');
    });

    it('someone disabled is no longer in charge (HU-19, criterion 5)', async () => {
      const { id } = await prepare({
        inChargeId: ids.disabled,
        closed: { at: new Date(), reason: 'x', byId: ids.disabled },
      });
      await colleague.post(`/admissions/${id}/reactivate`).expect(204);
      expect((await pageOf(id)).inChargeName).toBe('Clara Admite');
    });

    it('not with another one in progress, nor once started (HU-19, criteria 6, 8)', async () => {
      const NATIONAL_ID = uniqueDni();
      const closed = { at: new Date(), reason: 'x', byId: ids.admissions };
      const old = await prepare({ values: { NATIONAL_ID }, closed });
      const current = await prepare({ values: { NATIONAL_ID } });
      const res = await admissions
        .post(`/admissions/${old.id}/reactivate`)
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'DUPLICATE_ADMISSION',
        admissionId: current.id,
      });
      const started = await prepare();
      await assignTo(started.id).expect(204);
      const no = await admissions
        .post(`/admissions/${started.id}/reactivate`)
        .expect(409);
      expect(no.body).toMatchObject({ code: 'ADMISSION_STARTED' });
    });
  });
});
