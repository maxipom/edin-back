-- HU-14, HU-16, HU-64 · What the real forms need: groups of sections,
-- headings, checkboxes and lists. The forms come in the next migration: a new
-- value of an enum can't be used in the one that adds it.

-- CreateEnum
CREATE TYPE "SectionGroup" AS ENUM ('PERSONAL', 'HEALTH', 'TREATMENT');

-- AlterEnum
ALTER TYPE "QuestionType" ADD VALUE 'CHECKBOX';
ALTER TYPE "QuestionType" ADD VALUE 'CHOICE';
ALTER TYPE "QuestionType" ADD VALUE 'CHOICES';

-- AlterEnum
ALTER TYPE "QuestionField" ADD VALUE 'PROVINCE';
ALTER TYPE "QuestionField" ADD VALUE 'GUARDIAN_NATIONAL_ID';
ALTER TYPE "QuestionField" ADD VALUE 'GUARDIAN_IS_CONTACT';

-- AlterTable
ALTER TABLE "person" ADD COLUMN     "province" TEXT;

-- AlterTable
ALTER TABLE "form_section" ADD COLUMN     "group" "SectionGroup";

-- AlterTable
ALTER TABLE "form_question" ADD COLUMN     "heading" TEXT;

-- AlterTable
ALTER TABLE "admission" DROP COLUMN "completed_sections",
DROP COLUMN "total_sections",
ADD COLUMN     "missing_values" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "form_option" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "form_option_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "form_option_question_id_position_key" ON "form_option"("question_id", "position");

-- AddForeignKey
ALTER TABLE "form_option" ADD CONSTRAINT "form_option_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "form_question"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- What Prisma's schema can't express ────────────────────────────────────

-- As the questions they belong to: there may be answers to them (ADR-005).
CREATE TRIGGER form_option_no_delete BEFORE DELETE ON "form_option"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();

-- "Faltan [N] datos" of the admissions that don't have a therapist yet: the
-- required questions without an answer, as summaryOf() counts them. The ones
-- of a second contact are counted the next time the form is saved.
UPDATE "admission" a SET "missing_values" = (
  SELECT count(*)
  FROM "form_section" s
  JOIN "form_question" q ON q."section_id" = s."id"
  WHERE s."template_id" = a."template_id"
    AND s."required" AND q."required"
    AND (a."judicial" OR NOT s."judicial_only")
    AND (
      SELECT r."value" FROM "admission_answer" r
      WHERE r."admission_id" = a."id" AND r."question_id" = q."id" AND r."entry" = 0
      ORDER BY r."answered_at" DESC LIMIT 1
    ) IS NULL
)
WHERE a."assigned_at" IS NULL AND NOT a."ready";
