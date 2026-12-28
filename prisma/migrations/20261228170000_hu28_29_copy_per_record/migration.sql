-- HU-28, HU-29 · A copy is of one clinical record, not of the whole patient,
-- and nobody writes when it was asked for: a request says when it was sent.

-- The trigger names the column that goes away.
DROP TRIGGER copy_request_immutable ON "copy_request";
ALTER TABLE "copy_request" DROP COLUMN "asked_at";
CREATE TRIGGER copy_request_immutable BEFORE UPDATE ON "copy_request"
  FOR EACH ROW WHEN (
    OLD."status" <> 'PENDING'
    OR (OLD."id", OLD."patient_id", OLD."clinical_record_id", OLD."requested_by_id", OLD."requester", OLD."reason", OLD."created_at")
      IS DISTINCT FROM
      (NEW."id", NEW."patient_id", NEW."clinical_record_id", NEW."requested_by_id", NEW."requester", NEW."reason", NEW."created_at")
  )
  EXECUTE FUNCTION forbid_clinical_change();

-- One pending request per record: another area can have its own.
DROP INDEX "copy_request_one_pending";
CREATE UNIQUE INDEX "copy_request_one_pending" ON "copy_request"("clinical_record_id")
  WHERE "status" = 'PENDING';

-- Null only in the copies issued before this, which had every record.
ALTER TABLE "issued_copy" DROP COLUMN "asked_at",
ADD COLUMN "clinical_record_id" UUID;

-- CreateIndex
CREATE INDEX "issued_copy_clinical_record_id_idx" ON "issued_copy"("clinical_record_id");

-- AddForeignKey
ALTER TABLE "issued_copy" ADD CONSTRAINT "issued_copy_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
