/**
 * Patients, clinical records and evolutions for local development (HU-20,
 * HU-22, HU-24), until admission and "Registrar evolución" exist. Dates are
 * relative to today, so the "late" alerts look the same any day.
 * Idempotent: if the therapist already has patients, nothing is added.
 */
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { centerDay } from '../src/clinical-records/clinical-dates.js';
import {
  createDocument,
  createEvolution,
  createPatient,
  createRecord,
  patientDocumentType,
  type Signer,
} from './clinical-fixtures.js';

const THERAPIST_EMAIL = 'terapeuta@edin.test';
const SECOND_THERAPIST_EMAIL = 'direccion@edin.test';

const daysAgo = (n: number) =>
  centerDay(new Date(Date.now() - n * 24 * 60 * 60_000));

/** Sections of the psychology template, as in the design. */
const SESSIONS: [title: string, text: string][][] = [
  [
    [
      'Objetivos de la sesión',
      'Trabajar la anticipación de situaciones laborales que disparan angustia y revisar el registro de pensamientos de la semana.',
    ],
    [
      'Intervención',
      'Reestructuración cognitiva sobre la idea de "no voy a poder". Se acuerda practicar respiración diafragmática antes de las reuniones.',
    ],
    [
      'Episodios significativos',
      'Relata un episodio de angustia el martes en el trabajo, de menor intensidad que los anteriores; pudo quedarse en la reunión.',
    ],
    [
      'Cierre, sugerencias e indicaciones',
      'Continuar con el registro diario. Próxima sesión: revisar el registro y la práctica de respiración.',
    ],
  ],
  [
    [
      'Objetivos de la sesión',
      'Se retoma lo trabajado sobre la anticipación de situaciones laborales. Refiere haber dormido mejor durante la semana y poder sostener la rutina de la mañana.',
    ],
    ['Intervención', 'Psicoeducación sobre el ciclo de la ansiedad.'],
  ],
  [
    [
      'Objetivos de la sesión',
      'Primera sesión después del cambio de horario laboral. Trae preocupación por la evaluación de desempeño y por la relación con su equipo.',
    ],
    ['Episodios significativos', ''],
  ],
  [
    [
      'Objetivos de la sesión',
      'Se trabaja sobre el vínculo con su jefa y la dificultad para poner límites. Se propone registro de pensamientos automáticos.',
    ],
  ],
];

export async function seedClinicalRecords(prisma: PrismaClient) {
  const therapist = await prisma.user.findUniqueOrThrow({
    where: { email: THERAPIST_EMAIL },
    include: { person: true },
  });
  const second = await prisma.user.findUniqueOrThrow({
    where: { email: SECOND_THERAPIST_EMAIL },
    include: { person: true },
  });
  await prisma.user.update({
    where: { id: therapist.id },
    data: { licenseNumber: '12.345' },
  });
  const existing = await prisma.clinicalRecord.count({
    where: { therapistId: therapist.id },
  });
  if (existing > 0) {
    console.log('✔ patients already seeded');
    return;
  }

  const [psy, ped] = await Promise.all([
    prisma.area.findUniqueOrThrow({ where: { name: 'Psicología' } }),
    prisma.area.findUniqueOrThrow({ where: { name: 'Psicopedagogía' } }),
  ]);
  // Dirección's test user also treats patients, in Psicopedagogía.
  await prisma.userArea.upsert({
    where: { userId_areaId: { userId: second.id, areaId: ped.id } },
    update: {},
    create: { userId: second.id, areaId: ped.id },
  });
  const signer: Signer = {
    userId: therapist.id,
    personId: therapist.personId,
    name: `${therapist.person.firstName} ${therapist.person.lastName}`,
    licenseNumber: '12.345',
  };
  const secondSigner: Signer = {
    userId: second.id,
    personId: second.personId,
    name: `${second.person.firstName} ${second.person.lastName}`,
    // Without a license: the "MN" part must not show (HU-24, criterion 5).
    licenseNumber: null,
  };

  // Lucía: the full example of the designs (late, notes, documents, two areas).
  const lucia = await createPatient(prisma, {
    firstName: 'Lucía',
    lastName: 'Paredes',
    nationalId: '30123456',
    birthDate: '1992-03-01',
    phone: '11 5555-1234',
    email: 'lucia.paredes@correo.test',
    address: 'Av. Siempreviva 742, CABA',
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
  const luciaRecord = await createRecord(prisma, {
    patientId: lucia.id,
    therapistId: therapist.id,
    areaId: psy.id,
    openedAt: daysAgo(560),
    diagnoses: [
      { status: 'PRESUMPTIVE', text: 'Trastorno adaptativo' },
      { status: 'PRESUMPTIVE', text: 'Trastorno de ansiedad' },
    ],
  });
  // Once a week, with a long break: the "Período" filter has several years.
  for (let i = 0; i < 24; i++) {
    await createEvolution(prisma, {
      clinicalRecordId: luciaRecord.id,
      signer,
      sessionDate: daysAgo(23 + 7 * i + (i < 14 ? 0 : 280)),
      modality: i % 4 === 1 ? 'VIRTUAL' : 'IN_PERSON',
      sections: SESSIONS[i % SESSIONS.length]!,
      notes:
        i === 0
          ? ['Donde dice "el martes" corresponde al miércoles anterior.']
          : [],
    });
  }
  const luciaPed = await createRecord(prisma, {
    patientId: lucia.id,
    therapistId: second.id,
    areaId: ped.id,
    openedAt: daysAgo(90),
    diagnoses: [
      {
        status: 'DEFINITIVE',
        text: 'Dificultades en la organización del estudio',
      },
    ],
  });
  await createEvolution(prisma, {
    clinicalRecordId: luciaPed.id,
    signer: secondSigner,
    sessionDate: daysAgo(6),
    modality: 'VIRTUAL',
    sections: [['Objetivos de la sesión', 'Organización de la semana.']],
  });
  const consent = await patientDocumentType(
    prisma,
    'Consentimiento informado',
    true,
  );
  const report = await patientDocumentType(prisma, 'Informe', false);
  await createDocument(prisma, {
    patientId: lucia.id,
    documentTypeId: report.id,
    title: 'Informe para juzgado',
    fileName: 'informe-juzgado.pdf',
    mimeType: 'application/pdf',
    uploadedById: therapist.personId,
    uploadedAt: new Date(`${daysAgo(62)}T15:00:00Z`),
  });
  await createDocument(prisma, {
    patientId: lucia.id,
    areaId: psy.id,
    documentTypeId: consent.id,
    title: 'Consentimiento informado · Psicología',
    fileName: 'consentimiento.pdf',
    mimeType: 'application/pdf',
    uploadedById: therapist.personId,
    uploadedAt: new Date(`${daysAgo(43)}T13:00:00Z`),
    signedBy: {
      personId: lucia.personId,
      name: 'Lucía Paredes',
      at: new Date(`${daysAgo(43)}T14:00:00Z`),
    },
  });
  await createDocument(prisma, {
    patientId: lucia.id,
    // Only Dirección sees this one: terapeuta@ must not learn about the area.
    areaId: ped.id,
    documentTypeId: consent.id,
    title: 'Consentimiento informado · Psicopedagogía',
    fileName: 'consentimiento-psicopedagogia.docx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    uploadedById: second.personId,
    uploadedAt: new Date(`${daysAgo(20)}T13:00:00Z`),
  });

  // The rest of "Mis pacientes": days since the last evolution.
  const others: [string, string, number | null, string?][] = [
    // With a draft: "Evolución sin firmar".
    ['Mateo', 'Ruiz', 8],
    ['Sofía', 'Díaz', 4],
    ['Tomás', 'Ledesma', 1],
    ['Valentina', 'Sosa', 5],
    ['Joaquín', 'Vera', 3],
    ['Camila', 'Ortiz', 0],
    ['Bruno', 'Acosta', 6],
    // Opened 30 days ago without evolutions: late.
    ['Martina', 'Ibarra', null, 'Martu'],
  ];
  for (const [firstName, lastName, days, preferredName] of others) {
    const p = await createPatient(prisma, {
      firstName,
      lastName,
      ...(preferredName ? { preferredName } : {}),
      modality: 'IN_PERSON',
    });
    const r = await createRecord(prisma, {
      patientId: p.id,
      therapistId: therapist.id,
      areaId: psy.id,
      openedAt: daysAgo(days === null ? 30 : 120),
    });
    if (days !== null) {
      await createEvolution(prisma, {
        clinicalRecordId: r.id,
        signer,
        sessionDate: daysAgo(days),
        modality: 'IN_PERSON',
        sections: SESSIONS[1]!,
      });
    }
    if (firstName === 'Mateo') {
      await createEvolution(prisma, {
        clinicalRecordId: r.id,
        signer,
        sessionDate: daysAgo(1),
        modality: 'IN_PERSON',
        sections: SESSIONS[2]!,
        unsigned: true,
      });
    }
  }

  // Closed treatments.
  const closed: [string, string, number, string][] = [
    ['Julieta', 'Romero', 40, 'Alta'],
    [
      'Nicolás',
      'Herrera',
      75,
      'Dejó de venir después de las vacaciones y no respondió los llamados',
    ],
    ['Paula', 'Castro', 120, 'Alta'],
  ];
  for (const [firstName, lastName, closedDaysAgo, reason] of closed) {
    const p = await createPatient(prisma, { firstName, lastName });
    const r = await createRecord(prisma, {
      patientId: p.id,
      therapistId: therapist.id,
      areaId: psy.id,
      openedAt: daysAgo(closedDaysAgo + 200),
      closed: { on: daysAgo(closedDaysAgo), reason },
      diagnoses: [{ status: 'DEFINITIVE', text: 'Trastorno adaptativo' }],
    });
    await createEvolution(prisma, {
      clinicalRecordId: r.id,
      signer,
      sessionDate: daysAgo(closedDaysAgo + 3),
      modality: 'IN_PERSON',
      sections: SESSIONS[3]!,
    });
  }
  console.log('✔ patients and clinical records (terapeuta@edin.test)');
}

/**
 * A therapist asked for a copy of Lucía's record (HU-28): the warning
 * Dirección gets. Apart, so a database that already has patients gets it.
 */
export async function seedCopyRequest(prisma: PrismaClient) {
  const record = await prisma.clinicalRecord.findFirst({
    where: {
      therapist: { email: THERAPIST_EMAIL },
      patient: { person: { nationalId: '30123456' } },
      copyRequests: { none: {} },
    },
  });
  if (!record) return;
  await prisma.copyRequest.create({
    data: {
      patientId: record.patientId,
      clinicalRecordId: record.id,
      requestedById: record.therapistId,
      requester: 'PATIENT',
      createdAt: new Date(Date.now() - 5 * 60 * 60_000),
      reason: 'La necesita para presentar en la obra social.',
    },
  });
  console.log('✔ pending copy request (Lucía Paredes)');
}
