/**
 * Admissions for local development (HU-14 to HU-19): in progress, ready to
 * assign, started and closed. Lucía Paredes (DNI 30123456) already is a
 * patient, to try "Ya tenemos datos de esta persona".
 * Idempotent: if there are admissions already, nothing is added.
 */
import { insuranceLine } from '../src/admissions/known-person.js';
import { centerDay } from '../src/clinical-records/clinical-dates.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  type AdmissionInput,
  CONTACT_VALUES,
  createAdmission,
} from './admission-fixtures.js';
import { createPatient, createRecord } from './clinical-fixtures.js';

const DAY_MS = 24 * 60 * 60_000;
const before = (n: number) => new Date(Date.now() - n * DAY_MS);
const daysAgo = (n: number) => centerDay(before(n));

/**
 * The admission of the patients that seed-clinical.ts creates, to try "Ver
 * ficha" (HU-16). Also in a database seeded before: only for who lacks one.
 */
export async function seedPatientForms(prisma: PrismaClient) {
  const ines = await prisma.user.findUniqueOrThrow({
    where: { email: 'admision@edin.test' },
  });
  const patients = await prisma.patient.findMany({
    where: { admissions: { none: {} }, clinicalRecords: { some: {} } },
    include: {
      person: true,
      contacts: {
        where: { isEmergencyContact: true, active: true },
        take: 1,
        include: { person: true },
      },
      clinicalRecords: { orderBy: { openedAt: 'asc' }, take: 1 },
    },
  });
  for (const patient of patients) {
    const { id, person, contacts, clinicalRecords } = patient;
    const contact = contacts[0];
    const record = clinicalRecords[0]!;
    // Noon in Buenos Aires: the day is the same there.
    const assignedAt = new Date(record.openedAt.getTime() + 15 * 60 * 60_000);
    const values = {
      PREFERRED_NAME: person.preferredName,
      PRONOUNS: person.pronouns,
      NATIONAL_ID: person.nationalId,
      BIRTH_DATE: person.birthDate?.toISOString().slice(0, 10),
      PHONE: person.phone,
      EMAIL: person.email,
      HEALTH_INSURANCE: insuranceLine(patient),
      ADDRESS: person.address,
      CITY: person.city,
      PROVINCE: person.province,
      CONTACT_NAME:
        contact && `${contact.person.firstName} ${contact.person.lastName}`,
      CONTACT_RELATIONSHIP: contact?.relationship,
      CONTACT_PHONE: contact?.person.phone,
    };
    const admission = await createAdmission(prisma, {
      fullName: `${person.firstName} ${person.lastName}`,
      admittedOn: assignedAt.toISOString().slice(0, 10),
      inChargeId: ines.id,
      answeredAt: assignedAt,
      values: {
        REASON: CONTACT_VALUES.REASON,
        ...Object.fromEntries(Object.entries(values).filter(([, v]) => v)),
      },
    });
    await prisma.admission.update({
      where: { id: admission.id },
      data: {
        assignedAt,
        assignedById: ines.id,
        patientId: id,
        clinicalRecordId: record.id,
      },
    });
  }
  console.log(`✔ forms of ${patients.length} patients`);
}

export async function seedAdmissions(prisma: PrismaClient) {
  if ((await prisma.admission.count()) > 0) {
    console.log('✔ admissions already seeded');
    return;
  }
  const userOf = (email: string) =>
    prisma.user.findUniqueOrThrow({ where: { email } });
  const [ines, sofia, therapist, area] = await Promise.all([
    userOf('admision@edin.test'),
    userOf('direccion@edin.test'),
    userOf('terapeuta@edin.test'),
    prisma.area.findUniqueOrThrow({ where: { name: 'Psicología' } }),
  ]);

  const add = (input: Omit<AdmissionInput, 'inChargeId'>, byId = ines.id) =>
    createAdmission(prisma, { inChargeId: byId, ...input });

  await add({
    fullName: 'Carolina Vega',
    admittedOn: daysAgo(12),
    completeSections: 9,
    values: { ...CONTACT_VALUES, NATIONAL_ID: '32456789' },
  });
  await add({
    form: 'CHILD',
    fullName: 'Benjamín Sosa',
    admittedOn: daysAgo(8),
    completeSections: 4,
    values: {
      ...CONTACT_VALUES,
      NATIONAL_ID: '52345678',
      BIRTH_DATE: '2016-08-20',
      REASON: 'La escuela sugiere una evaluación por dificultades de atención.',
    },
  });
  await add(
    {
      fullName: 'Ramiro Funes',
      admittedOn: daysAgo(20),
      modality: 'VIRTUAL',
      values: {
        BIRTH_DATE: '1985-11-02',
        PHONE: '11 4444-2020',
        JUDICIAL: 'true',
        REASON: 'Derivado por el juzgado para iniciar tratamiento.',
      },
    },
    sofia.id,
  );
  await add({ fullName: 'Paula Rinaldi', admittedOn: daysAgo(1) });
  // Enough for more than one page.
  for (let i = 0; i < 20; i++) {
    const names = ['Agustina', 'Bautista', 'Delfina', 'Emilio', 'Florencia'];
    const lastNames = ['Aguirre', 'Benítez', 'Cabrera', 'Duarte'];
    await add({
      form: i % 3 === 0 ? 'CHILD' : 'ADULT',
      fullName: `${names[i % 5]!} ${lastNames[i % 4]!}`,
      admittedOn: daysAgo(3 + i * 2),
      values: {
        BIRTH_DATE: i % 3 === 0 ? '2014-05-10' : '1990-05-10',
        PHONE: '11 4444-3030',
      },
    });
  }

  await add({
    fullName: 'Hernán Quiroga',
    admittedOn: daysAgo(50),
    completeSections: 3,
    values: { ...CONTACT_VALUES, NATIONAL_ID: '28111222' },
    closed: {
      at: before(30),
      byId: ines.id,
      reason:
        'Prefiere esperar a ordenar sus horarios de trabajo. Va a volver a llamar en marzo.',
    },
  });
  await add({
    fullName: 'Elena Bustos',
    admittedOn: daysAgo(35),
    closed: {
      at: before(28),
      byId: sofia.id,
      reason: 'No respondió los llamados.',
    },
  });

  // Started: with the patient and the record that assigning creates.
  const started = await add({
    fullName: 'Diego Navarro',
    admittedOn: daysAgo(25),
    completeSections: 9,
    values: { ...CONTACT_VALUES, NATIONAL_ID: '33222111' },
  });
  const patient = await createPatient(prisma, {
    firstName: 'Diego',
    lastName: 'Navarro',
    nationalId: '33222111',
    birthDate: '1992-03-01',
    phone: '11 5555-1234',
    address: 'Av. Siempreviva 742, CABA',
    modality: 'IN_PERSON',
  });
  const record = await createRecord(prisma, {
    patientId: patient.id,
    therapistId: therapist.id,
    areaId: area.id,
    openedAt: daysAgo(0),
  });
  await prisma.admission.update({
    where: { id: started.id },
    data: {
      assignedAt: new Date(),
      assignedById: ines.id,
      patientId: patient.id,
      clinicalRecordId: record.id,
    },
  });
  console.log('✔ admissions (admision@edin.test)');
}
