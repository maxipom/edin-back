-- HU-20, HU-22, HU-24 · Patients, clinical records with their closures and
-- diagnoses, evolutions, clarification notes, signatures and patient
-- documents. Read-only for now: later stories write them and, locally, the
-- seed does. Also the permissions of the module and the patient, record and
-- role of the activity log.

-- CreateEnum
CREATE TYPE "SessionModality" AS ENUM ('IN_PERSON', 'VIRTUAL');

-- CreateEnum
CREATE TYPE "DiagnosisStatus" AS ENUM ('PRESUMPTIVE', 'DEFINITIVE');

-- CreateEnum
CREATE TYPE "SignatureMethod" AS ENUM ('PASSWORD', 'SESSION', 'EMAIL_CODE');

-- AlterEnum
ALTER TYPE "DocumentScope" ADD VALUE 'PATIENT';

-- AlterEnum
ALTER TYPE "DocumentSigner" ADD VALUE 'PATIENT';

-- PermissionCode: three new values. The type is replaced instead of using
-- ADD VALUE because PostgreSQL doesn't let a new value be used in the same
-- transaction that adds it, and the role changes at the end need them.
ALTER TYPE "PermissionCode" RENAME TO "PermissionCode_old";
CREATE TYPE "PermissionCode" AS ENUM ('team.view', 'team.manage', 'roles.manage', 'records.treat', 'records.view_all', 'admissions.register', 'patients.assign', 'patients.registry', 'records.manage', 'records.copy_request', 'records.copy_issue', 'documents.own', 'documents.files', 'documents.institutional_view', 'documents.institutional', 'supervisions.register', 'dashboard.view', 'activity.view');
ALTER TABLE "role_permission" ALTER COLUMN "permission" TYPE "PermissionCode"
  USING ("permission"::text::"PermissionCode");
DROP TYPE "PermissionCode_old";

-- AlterTable
ALTER TABLE "activity_log" ADD COLUMN     "actor_role" TEXT,
ADD COLUMN     "clinical_record_id" UUID,
ADD COLUMN     "patient_id" UUID;

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "license_number" TEXT;

-- AlterTable
ALTER TABLE "person" ADD COLUMN     "address" TEXT,
ADD COLUMN     "birth_date" DATE,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "national_id" TEXT,
ADD COLUMN     "phone" TEXT;

-- CreateTable
CREATE TABLE "patient" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "modality" "SessionModality",
    "health_insurance" TEXT,
    "health_insurance_plan" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_contact" (
    "id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "relationship" TEXT NOT NULL,
    "is_emergency_contact" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_record" (
    "id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "therapist_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    "opened_at" DATE NOT NULL,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinical_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_record_closure" (
    "id" UUID NOT NULL,
    "clinical_record_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "closed_by_id" UUID NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopened_by_id" UUID,
    "reopened_at" TIMESTAMP(3),

    CONSTRAINT "clinical_record_closure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnosis" (
    "id" UUID NOT NULL,
    "clinical_record_id" UUID NOT NULL,
    "status" "DiagnosisStatus" NOT NULL,
    "text" TEXT NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "license_number" TEXT,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diagnosis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evolution" (
    "id" UUID NOT NULL,
    "clinical_record_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "session_date" DATE NOT NULL,
    "modality" "SessionModality" NOT NULL,
    "signature_id" UUID,
    "discarded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "evolution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evolution_section" (
    "id" UUID NOT NULL,
    "evolution_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "evolution_section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clarification_note" (
    "id" UUID NOT NULL,
    "evolution_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "signature_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clarification_note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signature" (
    "id" UUID NOT NULL,
    "signer_id" UUID NOT NULL,
    "signer_name" TEXT NOT NULL,
    "signer_role" TEXT,
    "license_number" TEXT,
    "method" "SignatureMethod" NOT NULL,
    "password_verified_at" TIMESTAMP(3),
    "signed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "user_agent" TEXT,
    "content_hash" TEXT NOT NULL,
    "document_id" UUID,

    CONSTRAINT "signature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document" (
    "id" UUID NOT NULL,
    "patient_id" UUID,
    "area_id" UUID,
    "document_type_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signed_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "patient_person_id_key" ON "patient"("person_id");

-- CreateIndex
CREATE INDEX "patient_contact_patient_id_idx" ON "patient_contact"("patient_id");

-- CreateIndex
CREATE INDEX "clinical_record_therapist_id_idx" ON "clinical_record"("therapist_id");

-- CreateIndex
CREATE INDEX "clinical_record_patient_id_idx" ON "clinical_record"("patient_id");

-- CreateIndex
CREATE INDEX "clinical_record_closure_clinical_record_id_closed_at_idx" ON "clinical_record_closure"("clinical_record_id", "closed_at");

-- CreateIndex
CREATE INDEX "diagnosis_clinical_record_id_recorded_at_idx" ON "diagnosis"("clinical_record_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "evolution_signature_id_key" ON "evolution"("signature_id");

-- CreateIndex
CREATE INDEX "evolution_clinical_record_id_session_date_idx" ON "evolution"("clinical_record_id", "session_date");

-- CreateIndex
CREATE UNIQUE INDEX "evolution_section_evolution_id_position_key" ON "evolution_section"("evolution_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "clarification_note_signature_id_key" ON "clarification_note"("signature_id");

-- CreateIndex
CREATE INDEX "clarification_note_evolution_id_idx" ON "clarification_note"("evolution_id");

-- CreateIndex
CREATE INDEX "signature_document_id_idx" ON "signature"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_storage_key_key" ON "document"("storage_key");

-- CreateIndex
CREATE INDEX "document_patient_id_uploaded_at_idx" ON "document"("patient_id", "uploaded_at");

-- CreateIndex
CREATE INDEX "activity_log_patient_id_occurred_at_idx" ON "activity_log"("patient_id", "occurred_at");

-- CreateIndex
CREATE INDEX "activity_log_clinical_record_id_occurred_at_idx" ON "activity_log"("clinical_record_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "person_national_id_key" ON "person"("national_id");

-- AddForeignKey
ALTER TABLE "patient" ADD CONSTRAINT "patient_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_contact" ADD CONSTRAINT "patient_contact_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_contact" ADD CONSTRAINT "patient_contact_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record" ADD CONSTRAINT "clinical_record_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record" ADD CONSTRAINT "clinical_record_therapist_id_fkey" FOREIGN KEY ("therapist_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record" ADD CONSTRAINT "clinical_record_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "area"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record_closure" ADD CONSTRAINT "clinical_record_closure_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record_closure" ADD CONSTRAINT "clinical_record_closure_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_record_closure" ADD CONSTRAINT "clinical_record_closure_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evolution" ADD CONSTRAINT "evolution_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evolution" ADD CONSTRAINT "evolution_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evolution" ADD CONSTRAINT "evolution_signature_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "signature"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evolution_section" ADD CONSTRAINT "evolution_section_evolution_id_fkey" FOREIGN KEY ("evolution_id") REFERENCES "evolution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clarification_note" ADD CONSTRAINT "clarification_note_evolution_id_fkey" FOREIGN KEY ("evolution_id") REFERENCES "evolution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clarification_note" ADD CONSTRAINT "clarification_note_signature_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "signature"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signature" ADD CONSTRAINT "signature_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signature" ADD CONSTRAINT "signature_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "area"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_document_type_id_fkey" FOREIGN KEY ("document_type_id") REFERENCES "document_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- What Prisma's schema can't express ────────────────────────────────────

-- One open clinical record per patient and area (HU-57, criterion 3).
CREATE UNIQUE INDEX "clinical_record_one_open_per_area" ON "clinical_record"("patient_id", "area_id")
  WHERE "closed_at" IS NULL;

-- One closure in force per clinical record: closing twice at once fails.
CREATE UNIQUE INDEX "clinical_record_closure_one_in_force" ON "clinical_record_closure"("clinical_record_id")
  WHERE "reopened_at" IS NULL;

-- One draft per clinical record (HU-25, criterion 1).
CREATE UNIQUE INDEX "evolution_one_draft_per_record" ON "evolution"("clinical_record_id")
  WHERE "signature_id" IS NULL AND "discarded_at" IS NULL;

-- A signed evolution is never edited or deleted, and neither are its
-- sections, signatures or clarification notes (ADR-005, HU-24 criterion 9);
-- the same goes for a saved diagnosis (HU-60, criterion 6). The API has no
-- endpoint for it; this also stops a script or a bug.
CREATE FUNCTION forbid_clinical_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'saved clinical content can''t be changed (%)', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER signature_immutable BEFORE UPDATE OR DELETE ON "signature"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER clarification_note_immutable BEFORE UPDATE OR DELETE ON "clarification_note"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER diagnosis_immutable BEFORE UPDATE OR DELETE ON "diagnosis"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER evolution_signed_immutable BEFORE UPDATE ON "evolution"
  FOR EACH ROW WHEN (OLD."signature_id" IS NOT NULL)
  EXECUTE FUNCTION forbid_clinical_change();

-- Nothing is physically deleted (ADR-005), drafts included: a draft is
-- discarded with "discarded_at", a document with "active".
CREATE TRIGGER patient_no_delete BEFORE DELETE ON "patient"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER clinical_record_no_delete BEFORE DELETE ON "clinical_record"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER evolution_no_delete BEFORE DELETE ON "evolution"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER evolution_section_no_delete BEFORE DELETE ON "evolution_section"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER document_no_delete BEFORE DELETE ON "document"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();

-- A closure only changes once, to say who reopened the treatment and when.
CREATE TRIGGER clinical_record_closure_no_delete BEFORE DELETE ON "clinical_record_closure"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER clinical_record_closure_immutable BEFORE UPDATE ON "clinical_record_closure"
  FOR EACH ROW WHEN (
    OLD."reopened_at" IS NOT NULL
    OR (OLD."id", OLD."clinical_record_id", OLD."reason", OLD."closed_by_id", OLD."closed_at")
      IS DISTINCT FROM
      (NEW."id", NEW."clinical_record_id", NEW."reason", NEW."closed_by_id", NEW."closed_at")
  )
  EXECUTE FUNCTION forbid_clinical_change();

-- Sections can't be added to, changed in or moved to or from a signed
-- evolution. OLD is null on INSERT.
CREATE FUNCTION forbid_signed_section_change() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "evolution"
             WHERE "id" IN (OLD."evolution_id", NEW."evolution_id")
               AND "signature_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'saved clinical content can''t be changed (evolution_section)'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER evolution_section_signed_immutable
  BEFORE INSERT OR UPDATE ON "evolution_section"
  FOR EACH ROW EXECUTE FUNCTION forbid_signed_section_change();

-- Permissions by role ("Matriz de permisos", 26/12/2026) ────────────────

INSERT INTO "role_permission" ("role_id", "permission")
SELECT r."id", p."permission"::"PermissionCode"
FROM "role" r
JOIN (VALUES
  ('DIRECTION', 'records.manage'), ('DIRECTION', 'activity.view'),
  ('DIRECTION', 'documents.institutional_view'),
  ('THERAPIST', 'documents.institutional_view'),
  ('Admisión', 'patients.assign')
) AS p("role", "permission")
  ON p."role" = COALESCE(r."key"::text, r."name")
ON CONFLICT DO NOTHING;

-- Whoever manages the center's documents keeps seeing them.
INSERT INTO "role_permission" ("role_id", "permission")
SELECT "role_id", 'documents.institutional_view' FROM "role_permission"
WHERE "permission" = 'documents.institutional'
ON CONFLICT DO NOTHING;

-- Only Dirección has the general registry, and only Dirección and the
-- treating therapist read clinical records.
DELETE FROM "role_permission" rp
USING "role" r
WHERE r."id" = rp."role_id" AND r."key" IS NULL
  AND ((r."name" IN ('Coordinación', 'Admisión', 'Secretaría') AND rp."permission" = 'patients.registry')
    OR (r."name" = 'Coordinación' AND rp."permission" = 'records.view_all'));
