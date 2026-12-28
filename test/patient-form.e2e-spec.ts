import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import {
  type AdmissionInput,
  CONTACT_VALUES,
  createAdmission,
} from '../prisma/admission-fixtures.js';
import type { Signer } from '../prisma/clinical-fixtures.js';
import type { AdmissionPage } from '../src/admissions/admissions.service.js';
import type { SectionItem } from '../src/admissions/form-sections.js';
import type { PatientFormPage } from '../src/admissions/patient-form.service.js';
import type { PatientPage } from '../src/clinical-records/patients.service.js';
import type { QuestionField } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { as, daysAgo, prepareTherapist } from './clinical-helpers.js';
import { login, prepareMember, startApp } from './helpers.js';

// HU-16. Own users: e2e-form-*; every test creates its own person.
const ADMISSIONS = 'e2e-form-admissions@edin.test';
const DIRECTOR = 'e2e-form-director@edin.test';
const ANA = 'e2e-form-ana@edin.test';
const BRUNO = 'e2e-form-bruno@edin.test';

const uniqueDni = () => String(randomInt(10_000_000, 99_999_999));
type Client = ReturnType<typeof as>;
type Values = Partial<Record<QuestionField, string | null>>;

const NEW_SECTION = {
  title: 'Escuela',
  questions: [
    { label: 'Colegio', type: 'SHORT_TEXT' },
    { label: 'Repitió', type: 'YES_NO' },
  ],
};

describe('Ficha del paciente (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ana: Signer;
  let bruno: Signer;
  let admissionsId: string;
  let areas: Record<'psychology' | 'education', string>;
  let admissions: Client;
  let director: Client;
  let therapist: Client;
  let other: Client;

  const prepare = (input: Partial<AdmissionInput> = {}) =>
    createAdmission(prisma, {
      fullName: 'Lucía Ficha',
      admittedOn: daysAgo(5),
      inChargeId: admissionsId,
      ...input,
      values: { ...CONTACT_VALUES, NATIONAL_ID: uniqueDni(), ...input.values },
    });

  /** Assigned to Ana, or to whom it says. */
  const patientOf = async (
    input: Partial<AdmissionInput> = {},
    to = { areaId: areas.psychology, therapistId: ana.userId },
  ) => {
    const { id } = await prepare(input);
    await admissions.post(`/admissions/${id}/assign`, to).expect(204);
    const row = await prisma.admission.findUniqueOrThrow({ where: { id } });
    return {
      admissionId: id,
      patientId: row.patientId!,
      recordId: row.clinicalRecordId!,
    };
  };

  const formOf = async (patientId: string, who = therapist, query = '') =>
    (await who.get(`/patients/${patientId}/form${query}`).expect(200))
      .body as PatientFormPage;

  const sectionWith = (sections: SectionItem[], field: QuestionField) =>
    sections.find((s) => s.questions.some((q) => q.field === field))!;
  const valueIn = (
    sections: SectionItem[],
    field: QuestionField,
    entry = 0,
  ) => {
    const section = sectionWith(sections, field);
    const { id } = section.questions.find((q) => q.field === field)!;
    return section.answers.find((a) => a.questionId === id && a.entry === entry)
      ?.value;
  };

  const save = async (
    p: { patientId: string; admissionId: string },
    values: Values,
    who = therapist,
  ) => {
    // Read as Dirección: the questions are the same, and who tries may not.
    const { sections } = await formOf(
      p.patientId,
      director,
      `?admission=${p.admissionId}`,
    );
    const fields = Object.keys(values) as QuestionField[];
    const section = sectionWith(sections, fields[0]!);
    return who.put(
      `/patients/${p.patientId}/form/${p.admissionId}/sections/${section.id}`,
      {
        answers: fields.map((field) => ({
          questionId: section.questions.find((q) => q.field === field)!.id,
          entry: 0,
          value: values[field],
        })),
      },
    );
  };
  const add = (
    p: { patientId: string; admissionId: string },
    who = therapist,
    body: object = NEW_SECTION,
  ) =>
    who.post(`/patients/${p.patientId}/form/${p.admissionId}/sections`, body);

  beforeAll(async () => {
    ({ app, prisma } = await startApp());
    const me = await prepareMember(prisma, ADMISSIONS, ['Admisión']);
    admissionsId = me.id;
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    ana = await prepareTherapist(prisma, ANA, 'Ana', '12.345');
    bruno = await prepareTherapist(prisma, BRUNO, 'Bruno', '23.456');
    const area = async (name: string) =>
      (await prisma.area.findUniqueOrThrow({ where: { name } })).id;
    areas = {
      psychology: await area('Psicología'),
      education: await area('Psicopedagogía'),
    };
    await prisma.userArea.createMany({
      data: [ana, bruno].flatMap(({ userId }) =>
        Object.values(areas).map((areaId) => ({ userId, areaId })),
      ),
      skipDuplicates: true,
    });
    admissions = as(app, await login(app, ADMISSIONS));
    director = as(app, await login(app, DIRECTOR));
    therapist = as(app, await login(app, ANA));
    other = as(app, await login(app, BRUNO));
  });

  afterAll(() => app.close());

  it('the treating therapist opens it from the patient; it is logged', async () => {
    const p = await patientOf();
    const page = (await therapist.get(`/patients/${p.patientId}`))
      .body as PatientPage;
    expect(page.hasForm).toBe(true);

    const form = await formOf(p.patientId);
    expect(form).toMatchObject({
      name: 'Lucía Ficha',
      admissionId: p.admissionId,
      form: 'ADULT',
      canEdit: true,
    });
    expect(form.forms).toHaveLength(1);
    expect(valueIn(form.sections, 'PHONE')).toBe('11 5555-1234');
    const log = await prisma.activityLog.findFirst({
      where: { patientId: p.patientId, action: 'patient_form_viewed' },
    });
    expect(log).toMatchObject({ outcome: 'success', actorId: ana.personId });
  });

  it('nobody else: another therapist and Admisión get 403, and it is logged', async () => {
    const p = await patientOf();
    for (const who of [other, admissions]) {
      const res = await who.get(`/patients/${p.patientId}/form`).expect(403);
      expect(res.body).toMatchObject({ code: 'PATIENT_FORBIDDEN' });
    }
    expect((await save(p, { PHONE: '11 4444-4444' }, other)).status).toBe(403);
    expect((await add(p, other)).status).toBe(403);
    const denied = await prisma.activityLog.count({
      where: { patientId: p.patientId, outcome: 'denied' },
    });
    expect(denied).toBe(4);
  });

  it('a section saved after assigning updates the patient, and Admisión keeps the photo', async () => {
    const p = await patientOf();
    const res = await save(p, { PHONE: '11 4444-4444', CITY: null });
    expect(res.status).toBe(200);
    expect(valueIn((res.body as PatientFormPage).sections, 'PHONE')).toBe(
      '11 4444-4444',
    );
    const page = (await therapist.get(`/patients/${p.patientId}`))
      .body as PatientPage;
    expect(page.phone).toBe('11 4444-4444');

    const photo = (await admissions.get(`/admissions/${p.admissionId}`))
      .body as AdmissionPage;
    expect(photo.state).toBe('STARTED');
    expect(valueIn(photo.sections, 'PHONE')).toBe('11 5555-1234');

    // The previous value stays, and the log says which section, not what.
    const log = await prisma.activityLog.findFirstOrThrow({
      where: { patientId: p.patientId, action: 'patient_form_section_saved' },
    });
    expect(log.details).toBe(
      sectionWith((res.body as PatientFormPage).sections, 'PHONE').title,
    );
    expect(log.details).not.toContain('4444');
  });

  it('changes and empties the emergency contact on the patient header', async () => {
    const p = await patientOf();
    await save(p, { CONTACT_NAME: 'Raúl Ficha', CONTACT_ADDRESS: null });
    const page = (await therapist.get(`/patients/${p.patientId}`))
      .body as PatientPage;
    expect(page.emergencyContact).toEqual({
      name: 'Raúl Ficha',
      relationship: 'madre',
      phone: '11 5555-9876',
    });
    const contacts = await prisma.patientContact.findMany({
      where: { patientId: p.patientId },
    });
    expect(contacts.filter((c) => c.active)).toHaveLength(1);
    expect(contacts.length).toBe(2);
  });

  it('uses the same validations as the admission', async () => {
    const p = await patientOf();
    const res = await save(p, { PHONE: '12' });
    expect(res.status).toBe(400);
    expect(Object.values((res.body as { fields: object }).fields)).toEqual([
      'INVALID',
    ]);
  });

  describe('DNI y fecha de nacimiento', () => {
    it('the treating therapist changes them too', async () => {
      const old = uniqueDni();
      const p = await patientOf({ values: { NATIONAL_ID: old } });
      const dni = uniqueDni();
      const res = await save(p, { NATIONAL_ID: dni, BIRTH_DATE: '1990-01-01' });
      expect(res.status).toBe(200);
      const { person } = await prisma.patient.findUniqueOrThrow({
        where: { id: p.patientId },
        include: { person: true },
      });
      expect(person.nationalId).toBe(dni);
      expect(person.birthDate?.toISOString()).toContain('1990-01-01');
      // Who the person was before, and since when they're another one.
      const changes = await prisma.activityChange.findMany({
        where: { activity: { patientId: p.patientId } },
        orderBy: { position: 'asc' },
      });
      const digits = (dni: string | null) => dni?.replaceAll('.', '');
      expect([digits(changes[0]!.before), digits(changes[0]!.after)]).toEqual([
        old,
        dni,
      ]);
      expect([changes[1]!.before, changes[1]!.after]).toEqual([
        '01/03/1992',
        '01/01/1990',
      ]);
    });

    it('are corrected, never emptied', async () => {
      const p = await patientOf();
      const res = await save(p, { NATIONAL_ID: null });
      expect(res.status).toBe(400);
      expect(Object.values((res.body as { fields: object }).fields)).toEqual([
        'REQUIRED',
      ]);
    });

    it("someone else's DNI isn't saved", async () => {
      const [a, b] = [await patientOf(), await patientOf()];
      const { person } = await prisma.patient.findUniqueOrThrow({
        where: { id: b.patientId },
        include: { person: true },
      });
      const before = valueIn(
        (await formOf(a.patientId)).sections,
        'NATIONAL_ID',
      );
      const res = await save(a, { NATIONAL_ID: person.nationalId });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'DNI_TAKEN' });
      const after = valueIn(
        (await formOf(a.patientId)).sections,
        'NATIONAL_ID',
      );
      expect(after).toBe(before);
    });
  });

  describe('Agregar sección', () => {
    const lastOf = (page: { sections: SectionItem[] }) => page.sections.at(-1)!;

    it('in progress: last, optional, and still there after assigning', async () => {
      const { id } = await prepare();
      const url = `/admissions/${id}/sections`;
      const page = (await admissions.post(url, NEW_SECTION).expect(201))
        .body as AdmissionPage;
      const added = lastOf(page);
      expect(added).toMatchObject({
        title: 'Escuela',
        added: true,
        canRemove: true,
        required: false,
        status: { missing: 0, started: false },
      });
      expect(added.questions.map((q) => [q.label, q.type])).toEqual([
        ['Colegio', 'SHORT_TEXT'],
        ['Repitió', 'YES_NO'],
      ]);
      expect(page.ready).toBe(true);
      await admissions
        .put(`${url}/${added.id}`, {
          answers: [
            { questionId: added.questions[0]!.id, entry: 0, value: 'Nº 5' },
          ],
        })
        .expect(200);
      await admissions
        .post(`/admissions/${id}/assign`, {
          areaId: areas.psychology,
          therapistId: ana.userId,
        })
        .expect(204);
      const photo = (await admissions.get(`/admissions/${id}`))
        .body as AdmissionPage;
      expect(lastOf(photo)).toMatchObject({
        title: 'Escuela',
        canRemove: false,
      });
      const { patientId } = await prisma.admission.findUniqueOrThrow({
        where: { id },
      });
      const form = await formOf(patientId!);
      expect(lastOf(form).answers[0]?.value).toBe('Nº 5');
    });

    it('the model does not change for anyone else', async () => {
      const [a, b] = [await prepare(), await prepare()];
      await admissions.post(`/admissions/${a.id}/sections`, NEW_SECTION);
      const page = (await admissions.get(`/admissions/${b.id}`))
        .body as AdmissionPage;
      expect(page.sections.some((s) => s.added)).toBe(false);
    });

    it('rejects a repeated name, without looking at case or accents', async () => {
      const { id } = await prepare();
      const url = `/admissions/${id}/sections`;
      await admissions.post(url, NEW_SECTION).expect(201);
      const { sections } = (await admissions.get(`/admissions/${id}`))
        .body as AdmissionPage;
      for (const title of [' ESCUELA ', sections[0]!.title.toUpperCase()]) {
        const res = await admissions.post(url, { ...NEW_SECTION, title });
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ code: 'SECTION_NAME_TAKEN' });
      }
    });

    it('needs a name, a field, and the name of each field', async () => {
      const { id } = await prepare();
      for (const [body, fields] of [
        [
          { title: ' ', questions: [] },
          { title: 'REQUIRED', questions: 'REQUIRED' },
        ],
        [
          { title: 'X', questions: [{ label: ' ', type: 'DATE' }] },
          { questions: 'REQUIRED' },
        ],
        [
          { title: 'X', questions: [{ label: 'Y', type: 'FILE' }] },
          { questions: 'INVALID' },
        ],
      ]) {
        const res = await admissions.post(
          `/admissions/${id}/sections`,
          body as object,
        );
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ fields });
      }
    });

    it('added after assigning: everyone who treats them sees it', async () => {
      const p = await patientOf();
      const page = (await add(p).expect(201)).body as PatientFormPage;
      expect(lastOf(page)).toMatchObject({ title: 'Escuela', added: true });
      expect(lastOf(await formOf(p.patientId, director)).title).toBe('Escuela');
      // Admisión keeps the photo of when it was assigned.
      const photo = (await admissions.get(`/admissions/${p.admissionId}`))
        .body as AdmissionPage;
      expect(photo.sections.some((s) => s.added)).toBe(false);

      // Bruno treats them too, in another area, with the same form.
      await prisma.clinicalRecord.create({
        data: {
          patientId: p.patientId,
          therapistId: bruno.userId,
          areaId: areas.education,
          openedAt: new Date(daysAgo(0)),
        },
      });
      const his = await formOf(p.patientId, other);
      expect(his.canEdit).toBe(true);
      expect(lastOf(his)).toMatchObject({ title: 'Escuela', added: true });
      const repeated = await add(p, other);
      expect(repeated.status).toBe(409);
      expect(repeated.body).toMatchObject({ code: 'SECTION_NAME_TAKEN' });
    });

    it('is removed only while blank, and never one of the model', async () => {
      const p = await patientOf();
      const url = `/patients/${p.patientId}/form/${p.admissionId}/sections`;
      const added = lastOf((await add(p)).body as PatientFormPage);
      const answer = (value: string | null) =>
        therapist.put(`${url}/${added.id}`, {
          answers: [{ questionId: added.questions[1]!.id, entry: 0, value }],
        });
      const written = (await answer('true')).body as PatientFormPage;
      expect(lastOf(written).canRemove).toBe(false);
      const refused = await therapist.delete(`${url}/${added.id}`);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: 'SECTION_NOT_EMPTY' });

      expect(
        lastOf((await answer(null)).body as PatientFormPage).canRemove,
      ).toBe(true);
      const gone = (await therapist.delete(`${url}/${added.id}`).expect(200))
        .body as PatientFormPage;
      expect(gone.sections.some((s) => s.added)).toBe(false);
      await therapist.delete(`${url}/${gone.sections[0]!.id}`).expect(404);
      // The name can be used again.
      await add(p).expect(201);
    });
  });

  it('closed treatment: the therapist reads it, only Dirección edits', async () => {
    const p = await patientOf();
    await therapist
      .post(`/clinical-records/${p.recordId}/close`, { reason: 'Alta' })
      .expect(204);
    const form = await formOf(p.patientId);
    expect(form.canEdit).toBe(false);
    expect((await save(p, { PHONE: '11 4444-4444' })).status).toBe(403);
    expect((await save(p, { PHONE: '11 4444-4444' }, director)).status).toBe(
      200,
    );
  });

  it('two admissions: each therapist sees their own form, with the same contact data', async () => {
    const dni = uniqueDni();
    const first = await patientOf({ values: { NATIONAL_ID: dni } });
    const { id } = await prepare({
      values: {
        NATIONAL_ID: dni,
        PHONE: '11 7777-7777',
        REASON: 'Otro motivo',
      },
    });
    await prisma.admission.update({
      where: { id },
      data: { personConfirmed: true },
    });
    await admissions
      .post(`/admissions/${id}/assign`, {
        areaId: areas.education,
        therapistId: bruno.userId,
      })
      .expect(204);

    const hers = await formOf(first.patientId);
    expect(hers.forms.map((f) => f.admissionId)).toEqual([first.admissionId]);
    expect(valueIn(hers.sections, 'PHONE')).toBe('11 7777-7777');
    expect(valueIn(hers.sections, 'REASON')).not.toBe('Otro motivo');
    await therapist
      .get(`/patients/${first.patientId}/form?admission=${id}`)
      .expect(403);

    const newDni = uniqueDni();
    await save(first, { PHONE: '11 8888-8888', NATIONAL_ID: newDni });
    const his = await formOf(first.patientId, other);
    expect(his.admissionId).toBe(id);
    expect(valueIn(his.sections, 'PHONE')).toBe('11 8888-8888');
    expect(valueIn(his.sections, 'NATIONAL_ID')).toBe(newDni);
    expect((await formOf(first.patientId, director)).forms).toHaveLength(2);
  });

  it('the guardian is the contact, then someone else: in the patient and in their other form', async () => {
    const dni = uniqueDni();
    const child = await patientOf({
      form: 'CHILD',
      values: {
        NATIONAL_ID: dni,
        GUARDIAN_IS_CONTACT: 'true',
        CONTACT_NAME: [],
        CONTACT_RELATIONSHIP: [],
        CONTACT_PHONE: [],
        CONTACT_ADDRESS: [],
      },
    });
    // The adult form doesn't ask who the guardian is.
    const { id } = await prepare({ values: { NATIONAL_ID: dni } });
    await prisma.admission.update({
      where: { id },
      data: { personConfirmed: true },
    });
    await admissions
      .post(`/admissions/${id}/assign`, {
        areaId: areas.education,
        therapistId: bruno.userId,
      })
      .expect(204);
    const contact = async () =>
      (
        (await therapist.get(`/patients/${child.patientId}`))
          .body as PatientPage
      ).emergencyContact;
    const adult = async (field: QuestionField) =>
      valueIn((await formOf(child.patientId, other)).sections, field);

    // Theirs again, and with another phone.
    const same = await save(child, {
      GUARDIAN_IS_CONTACT: 'true',
      GUARDIAN_PHONE: '11 4444-4444',
    });
    expect(same.status).toBe(200);
    expect(await contact()).toEqual({
      name: 'Marta Paredes',
      relationship: 'madre',
      phone: '11 4444-4444',
    });
    expect(await adult('CONTACT_PHONE')).toBe('11 4444-4444');

    const another = await save(child, {
      GUARDIAN_IS_CONTACT: null,
      CONTACT_NAME: 'Raúl Ficha',
      CONTACT_RELATIONSHIP: 'tío',
      CONTACT_PHONE: '11 3333-3333',
    });
    expect(another.status).toBe(200);
    expect(await contact()).toEqual({
      name: 'Raúl Ficha',
      relationship: 'tío',
      phone: '11 3333-3333',
    });
    expect(await adult('CONTACT_NAME')).toBe('Raúl Ficha');
    const active = await prisma.patientContact.findMany({
      where: { patientId: child.patientId, active: true },
      include: { person: true },
      orderBy: { person: { firstName: 'asc' } },
    });
    expect(active.map((c) => [c.person.firstName, c.isLegalGuardian])).toEqual([
      ['Marta', true],
      ['Raúl', false],
    ]);
  });

  it('two people in the same section keep both changes', async () => {
    const p = await patientOf();
    const [a, b] = await Promise.all([
      save(p, { PHONE: '11 3333-3333' }),
      save(p, { CITY: 'Rosario' }, director),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const { sections } = await formOf(p.patientId);
    expect(valueIn(sections, 'PHONE')).toBe('11 3333-3333');
    expect(valueIn(sections, 'CITY')).toBe('Rosario');
  });

  it('the database refuses to edit or delete an added section', async () => {
    const p = await patientOf();
    const added = ((await add(p)).body as PatientFormPage).sections.at(-1)!;
    await expect(
      prisma.formSection.update({
        where: { id: added.id },
        data: { title: 'Otra' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.formQuestion.delete({ where: { id: added.questions[0]!.id } }),
    ).rejects.toThrow();
  });
});
