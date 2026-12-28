-- HU-60 · "Corregir diagnóstico": the new one says which one it corrects, so
-- the wrong one is not touched (Decreto 1089/2012, art. 15). A diagnosis is
-- corrected once: the correction is the one that can be corrected again.

-- AlterTable
ALTER TABLE "diagnosis" ADD COLUMN     "corrects_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "diagnosis_corrects_id_key" ON "diagnosis"("corrects_id");

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "diagnosis"("id") ON DELETE SET NULL ON UPDATE CASCADE;

