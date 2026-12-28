/**
 * Builds patients, clinical records and signed evolutions directly in the
 * database, for the development seed and the e2e tests. Admission, which
 * creates patients and records, comes with later stories. Never used by the app itself.
 */
import { createHash, randomUUID } from 'node:crypto';
import { nameKey } from '../src/common/name-key.js';
import {
  evolutionHash,
  noteHash,
} from '../src/clinical-records/evolution-content.js';
import type {
  DiagnosisStatus,
  EvolutionFormat,
  PrismaClient,
  SessionModality,
} from '../src/generated/prisma/client.js';

type Db = Pick<
  PrismaClient,
  | 'person'
  | 'patient'
  | 'clinicalRecord'
  | 'clinicalRecordClosure'
  | 'diagnosis'
  | 'evolution'
  | 'signature'
  | 'clarificationNote'
  | 'document'
  | 'documentType'
>;

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

/** A "YYYY-MM-DD" day as a @db.Date value. */
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

export interface PatientInput {
  firstName: string;
  lastName: string;
  preferredName?: string;
  nationalId?: string;
  birthDate?: string;
  phone?: string;
  email?: string;
  address?: string;
  modality?: SessionModality;
  healthInsurance?: string;
  healthInsurancePlan?: string;
  emergencyContact?: {
    firstName: string;
    lastName: string;
    relationship: string;
    phone?: string;
  };
}

export async function createPatient(db: Db, p: PatientInput) {
  const contact = p.emergencyContact;
  return db.patient.create({
    data: {
      modality: p.modality ?? null,
      healthInsurance: p.healthInsurance ?? null,
      healthInsurancePlan: p.healthInsurancePlan ?? null,
      person: {
        create: {
          firstName: p.firstName,
          lastName: p.lastName,
          preferredName: p.preferredName ?? null,
          nationalId: p.nationalId ?? null,
          birthDate: p.birthDate ? day(p.birthDate) : null,
          phone: p.phone ?? null,
          email: p.email ?? null,
          address: p.address ?? null,
        },
      },
      ...(contact
        ? {
            contacts: {
              create: {
                relationship: contact.relationship,
                isEmergencyContact: true,
                person: {
                  create: {
                    firstName: contact.firstName,
                    lastName: contact.lastName,
                    phone: contact.phone ?? null,
                  },
                },
              },
            },
          }
        : {}),
    },
  });
}

export interface RecordInput {
  patientId: string;
  therapistId: string;
  areaId: string;
  openedAt: string;
  /** Closed that day at noon, by the treating therapist, with that reason. */
  closed?: { on: string; reason: string };
  /** Oldest first: the last one is in force. */
  diagnoses?: { status: DiagnosisStatus; text: string }[];
}

export async function createRecord(db: Db, r: RecordInput) {
  const closedAt = r.closed ? new Date(`${r.closed.on}T15:00:00Z`) : null;
  const record = await db.clinicalRecord.create({
    data: {
      patientId: r.patientId,
      therapistId: r.therapistId,
      areaId: r.areaId,
      openedAt: day(r.openedAt),
      closedAt,
    },
  });
  if (r.closed && closedAt) {
    await db.clinicalRecordClosure.create({
      data: {
        clinicalRecordId: record.id,
        reason: r.closed.reason,
        closedById: r.therapistId,
        closedAt,
      },
    });
  }
  for (const [i, d] of (r.diagnoses ?? []).entries()) {
    await db.diagnosis.create({
      data: {
        clinicalRecordId: record.id,
        ...d,
        recordedById: r.therapistId,
        // A month apart, so the newest is clear.
        recordedAt: new Date(
          day(r.openedAt).getTime() + (i * 30 + 1) * 86_400_000,
        ),
      },
    });
  }
  return record;
}

/** Who signs: a team member, with the legal name and license printed on it. */
export interface Signer {
  userId: string;
  personId: string;
  name: string;
  licenseNumber: string | null;
}

function sign(db: Db, signer: Signer, contentHash: string, signedAt: Date) {
  return db.signature.create({
    data: {
      signerId: signer.personId,
      signerName: signer.name,
      signerRole: 'Terapeuta',
      licenseNumber: signer.licenseNumber,
      method: 'PASSWORD',
      passwordVerifiedAt: signedAt,
      signedAt,
      contentHash,
    },
  });
}

export interface EvolutionInput {
  clinicalRecordId: string;
  signer: Signer;
  sessionDate: string;
  modality: SessionModality;
  /** Integrativo if left out. */
  format?: EvolutionFormat;
  sections: [title: string, text: string][];
  /** Leave the evolution as a draft. */
  unsigned?: boolean;
  /** Signed when created, oldest first. */
  notes?: string[];
}

/**
 * A draft with its sections, then signed (as Firmar evolución does:
 * the sections can't change once the evolution has a signature).
 */
export async function createEvolution(db: Db, e: EvolutionInput) {
  const format = e.format ?? 'INTEGRATIVE';
  const evolution = await db.evolution.create({
    data: {
      format,
      clinicalRecordId: e.clinicalRecordId,
      authorId: e.signer.userId,
      sessionDate: day(e.sessionDate),
      modality: e.modality,
      sections: {
        create: e.sections.map(([title, text], position) => ({
          position,
          title,
          text,
        })),
      },
    },
  });
  if (e.unsigned) return evolution;
  // Signed at 18:20 Buenos Aires time on the session day.
  const signedAt = new Date(`${e.sessionDate}T21:20:00Z`);
  const signature = await sign(
    db,
    e.signer,
    evolutionHash({
      id: evolution.id,
      clinicalRecordId: e.clinicalRecordId,
      sessionDate: e.sessionDate,
      modality: e.modality,
      format,
      sections: e.sections.map(([title, text]) => ({ title, text })),
    }),
    signedAt,
  );
  await db.evolution.update({
    where: { id: evolution.id },
    data: { signatureId: signature.id },
  });
  let minutes = 20;
  for (const text of e.notes ?? []) {
    const noteAt = new Date(signedAt.getTime() + minutes * 60_000);
    minutes += 20;
    const id = randomUUID();
    const noteSignature = await sign(
      db,
      e.signer,
      noteHash({ id, evolutionId: evolution.id, text }),
      noteAt,
    );
    await db.clarificationNote.create({
      data: {
        id,
        evolutionId: evolution.id,
        text,
        signatureId: noteSignature.id,
        createdAt: noteAt,
      },
    });
  }
  return evolution;
}

export interface DocumentInput {
  patientId: string;
  /** Without it, a general document: every therapist of the patient sees it. */
  areaId?: string;
  documentTypeId: string;
  title: string;
  fileName: string;
  mimeType: string;
  uploadedById: string;
  uploadedAt: Date;
  /** Who signed it, if the type asks for signatures and it's signed. */
  signedBy?: { personId: string; name: string; at: Date };
}

export async function createDocument(db: Db, d: DocumentInput) {
  const content = `${d.title}:${d.fileName}:${d.uploadedAt.toISOString()}`;
  const doc = await db.document.create({
    data: {
      patientId: d.patientId,
      areaId: d.areaId ?? null,
      documentTypeId: d.documentTypeId,
      title: d.title,
      fileName: d.fileName,
      mimeType: d.mimeType,
      sizeBytes: 120_000,
      sha256: sha256(content),
      // No storage yet: the key says where it would be.
      storageKey: `patients/${d.patientId}/${sha256(content)}`,
      uploadedById: d.uploadedById,
      uploadedAt: d.uploadedAt,
      signedAt: d.signedBy?.at ?? null,
    },
  });
  if (d.signedBy) {
    await db.signature.create({
      data: {
        signerId: d.signedBy.personId,
        signerName: d.signedBy.name,
        licenseNumber: null,
        method: 'EMAIL_CODE',
        signedAt: d.signedBy.at,
        contentHash: doc.sha256,
        documentId: doc.id,
      },
    });
  }
  return doc;
}

/**
 * The patient document types the seed and the tests use. Created here
 * (not in a migration) until Gestión de documentación defines them.
 */
export async function patientDocumentType(
  db: Db,
  name: string,
  signedByPatient: boolean,
) {
  const found = await db.documentType.findFirst({
    where: { name, scope: 'PATIENT', active: true },
  });
  if (found) return found;
  return db.documentType.create({
    data: {
      name,
      nameKey: nameKey(name),
      scope: 'PATIENT',
      signers: signedByPatient ? ['PATIENT'] : [],
      expires: false,
      position: 0,
    },
  });
}
