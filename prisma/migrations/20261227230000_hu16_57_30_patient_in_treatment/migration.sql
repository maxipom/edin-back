-- HU-16, HU-57, HU-30 · Patient in treatment: sections added to the form of
-- one person, and access to read someone else's clinical record. (HU-57 only
-- adds rows to tables that already exist.)

-- CreateEnum
CREATE TYPE "RecordAccessEnd" AS ENUM ('REVOKED', 'EXPIRED', 'TREATMENT_CLOSED', 'USER_DISABLED');

-- DropForeignKey
ALTER TABLE "form_section" DROP CONSTRAINT "form_section_template_id_fkey";

-- AlterTable
ALTER TABLE "form_section" ADD COLUMN     "admission_id" UUID,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "created_by_id" UUID,
ADD COLUMN     "removed_at" TIMESTAMP(3),
ADD COLUMN     "removed_by_id" UUID,
ALTER COLUMN "template_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "record_access" (
    "id" UUID NOT NULL,
    "clinical_record_id" UUID NOT NULL,
    "reader_id" UUID NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_on" DATE NOT NULL,
    "ended_at" TIMESTAMP(3),
    "end_reason" "RecordAccessEnd",
    "ended_by_id" UUID,

    CONSTRAINT "record_access_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "record_access_clinical_record_id_idx" ON "record_access"("clinical_record_id");

-- CreateIndex
CREATE INDEX "record_access_reader_id_idx" ON "record_access"("reader_id");

-- CreateIndex
CREATE UNIQUE INDEX "form_section_admission_id_position_key" ON "form_section"("admission_id", "position");

-- AddForeignKey
ALTER TABLE "record_access" ADD CONSTRAINT "record_access_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_access" ADD CONSTRAINT "record_access_reader_id_fkey" FOREIGN KEY ("reader_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_access" ADD CONSTRAINT "record_access_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_access" ADD CONSTRAINT "record_access_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "form_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- What Prisma's schema can't express ────────────────────────────────────

-- A section belongs to a template or to one person's form, never to both.
-- An added one says who added it and is optional.
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_one_owner"
  CHECK (num_nonnulls("template_id", "admission_id") = 1);
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_added_optional"
  CHECK ("admission_id" IS NULL
    OR ("created_by_id" IS NOT NULL AND NOT "required" AND NOT "judicial_only"));
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_removal_complete"
  CHECK (num_nulls("removed_at", "removed_by_id") IN (0, 2));

-- Sections and questions are never deleted: there may be answers to them
-- (ADR-005). An added section only changes once, to say who removed it.
CREATE TRIGGER form_section_no_delete BEFORE DELETE ON "form_section"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER form_question_no_delete BEFORE DELETE ON "form_question"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER form_section_added_immutable BEFORE UPDATE ON "form_section"
  FOR EACH ROW WHEN (
    OLD."admission_id" IS NOT NULL AND (
      OLD."removed_at" IS NOT NULL
      OR (OLD."id", OLD."admission_id", OLD."position", OLD."title", OLD."created_by_id", OLD."created_at")
        IS DISTINCT FROM
        (NEW."id", NEW."admission_id", NEW."position", NEW."title", NEW."created_by_id", NEW."created_at")
    )
  )
  EXECUTE FUNCTION forbid_clinical_change();

-- One access without ending per record and reader (HU-30).
CREATE UNIQUE INDEX "record_access_one_in_force" ON "record_access"("clinical_record_id", "reader_id")
  WHERE "ended_at" IS NULL;
ALTER TABLE "record_access" ADD CONSTRAINT "record_access_end_complete"
  CHECK (num_nulls("ended_at", "end_reason") IN (0, 2));

-- An access only changes once, to say when and why it ended.
CREATE TRIGGER record_access_no_delete BEFORE DELETE ON "record_access"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER record_access_immutable BEFORE UPDATE ON "record_access"
  FOR EACH ROW WHEN (
    OLD."ended_at" IS NOT NULL
    OR (OLD."id", OLD."clinical_record_id", OLD."reader_id", OLD."granted_by_id", OLD."granted_at", OLD."expires_on")
      IS DISTINCT FROM
      (NEW."id", NEW."clinical_record_id", NEW."reader_id", NEW."granted_by_id", NEW."granted_at", NEW."expires_on")
  )
  EXECUTE FUNCTION forbid_clinical_change();
