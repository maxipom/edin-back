-- HU-28, HU-29, HU-21, HU-32 · Copies of the clinical record, and what the
-- activity log needs to be read. (HU-21 only reads tables that exist.)

-- CreateEnum
CREATE TYPE "CopyRequester" AS ENUM ('PATIENT', 'LEGAL_GUARDIAN', 'COURT', 'OTHER');

-- CreateEnum
CREATE TYPE "CopyRequestStatus" AS ENUM ('PENDING', 'ISSUED', 'CANCELLED', 'DISCARDED');

-- CreateTable
CREATE TABLE "activity_change" (
    "id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,

    CONSTRAINT "activity_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "copy_request" (
    "id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinical_record_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "requester" "CopyRequester" NOT NULL,
    "asked_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CopyRequestStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" UUID,

    CONSTRAINT "copy_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issued_copy" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "patient_id" UUID NOT NULL,
    "copy_request_id" UUID,
    "requester" "CopyRequester" NOT NULL,
    "asked_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "authorization_seen" BOOLEAN NOT NULL DEFAULT false,
    "pages" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "signature_id" UUID NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issued_copy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "activity_change_activity_id_position_key" ON "activity_change"("activity_id", "position");

-- CreateIndex
CREATE INDEX "copy_request_patient_id_idx" ON "copy_request"("patient_id");

-- CreateIndex
CREATE INDEX "copy_request_clinical_record_id_idx" ON "copy_request"("clinical_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_copy_number_key" ON "issued_copy"("number");

-- CreateIndex
CREATE UNIQUE INDEX "issued_copy_copy_request_id_key" ON "issued_copy"("copy_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_copy_signature_id_key" ON "issued_copy"("signature_id");

-- CreateIndex
CREATE INDEX "issued_copy_patient_id_idx" ON "issued_copy"("patient_id");

-- CreateIndex
CREATE INDEX "activity_log_entity_id_occurred_at_idx" ON "activity_log"("entity_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "activity_change" ADD CONSTRAINT "activity_change_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity_log"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "copy_request" ADD CONSTRAINT "copy_request_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "copy_request" ADD CONSTRAINT "copy_request_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "copy_request" ADD CONSTRAINT "copy_request_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "copy_request" ADD CONSTRAINT "copy_request_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_copy" ADD CONSTRAINT "issued_copy_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_copy" ADD CONSTRAINT "issued_copy_copy_request_id_fkey" FOREIGN KEY ("copy_request_id") REFERENCES "copy_request"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_copy" ADD CONSTRAINT "issued_copy_signature_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "signature"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- What Prisma's schema can't express ────────────────────────────────────

-- One pending request per patient, also with two therapists asking at the
-- same time (HU-28, criterion 5).
CREATE UNIQUE INDEX "copy_request_one_pending" ON "copy_request"("patient_id")
  WHERE "status" = 'PENDING';
ALTER TABLE "copy_request" ADD CONSTRAINT "copy_request_resolution_complete"
  CHECK (("status" = 'PENDING') = ("resolved_at" IS NULL)
    AND num_nulls("resolved_at", "resolved_by_id") IN (0, 2));

-- A request only changes once, to say how it ended; an issued copy, never.
CREATE TRIGGER copy_request_no_delete BEFORE DELETE ON "copy_request"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER copy_request_immutable BEFORE UPDATE ON "copy_request"
  FOR EACH ROW WHEN (
    OLD."status" <> 'PENDING'
    OR (OLD."id", OLD."patient_id", OLD."clinical_record_id", OLD."requested_by_id", OLD."requester", OLD."asked_at", OLD."reason", OLD."created_at")
      IS DISTINCT FROM
      (NEW."id", NEW."patient_id", NEW."clinical_record_id", NEW."requested_by_id", NEW."requester", NEW."asked_at", NEW."reason", NEW."created_at")
  )
  EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER issued_copy_immutable BEFORE UPDATE OR DELETE ON "issued_copy"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();

-- Someone else asks for it: only with the patient's written authorization.
ALTER TABLE "issued_copy" ADD CONSTRAINT "issued_copy_authorized"
  CHECK ("requester" <> 'OTHER' OR "authorization_seen");

-- The activity log is only added to (HU-32, criterion 8).
CREATE TRIGGER activity_log_immutable BEFORE UPDATE OR DELETE ON "activity_log"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER activity_change_immutable BEFORE UPDATE OR DELETE ON "activity_change"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
