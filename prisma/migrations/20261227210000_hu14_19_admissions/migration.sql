-- HU-14, HU-15, HU-17, HU-18, HU-19 · Admissions: the forms (sections and
-- questions, as data), the admissions with their answers and closures, and
-- what the patient takes from them when a therapist is assigned.

-- CreateEnum
CREATE TYPE "AdmissionForm" AS ENUM ('ADULT', 'CHILD');

-- CreateEnum
CREATE TYPE "QuestionType" AS ENUM ('SHORT_TEXT', 'LONG_TEXT', 'DATE', 'YES_NO');

-- CreateEnum
CREATE TYPE "QuestionField" AS ENUM ('FULL_NAME', 'PREFERRED_NAME', 'PRONOUNS', 'NATIONAL_ID', 'BIRTH_DATE', 'PHONE', 'EMAIL', 'HEALTH_INSURANCE', 'ADDRESS', 'CITY', 'JUDICIAL', 'REASON', 'CONTACT_NAME', 'CONTACT_RELATIONSHIP', 'CONTACT_PHONE', 'CONTACT_ADDRESS', 'GUARDIAN_NAME', 'GUARDIAN_RELATIONSHIP', 'GUARDIAN_PHONE');

-- CreateEnum
CREATE TYPE "QuestionGroup" AS ENUM ('EMERGENCY_CONTACT', 'LEGAL_GUARDIAN');

-- AlterTable
ALTER TABLE "patient_contact" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "is_legal_guardian" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "person" ADD COLUMN     "city" TEXT;

-- CreateTable
CREATE TABLE "form_template" (
    "id" UUID NOT NULL,
    "form" "AdmissionForm" NOT NULL,
    "version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "form_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_section" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "index_title" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "judicial_only" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "form_section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_question" (
    "id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "help" TEXT,
    "type" "QuestionType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "field" "QuestionField",
    "group" "QuestionGroup",

    CONSTRAINT "form_question_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission" (
    "id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "admitted_on" DATE NOT NULL,
    "modality" "SessionModality" NOT NULL,
    "in_charge_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "preferred_name" TEXT,
    "search_key" TEXT NOT NULL,
    "national_id" TEXT,
    "birth_date" DATE,
    "judicial" BOOLEAN NOT NULL DEFAULT false,
    "completed_sections" INTEGER NOT NULL DEFAULT 0,
    "total_sections" INTEGER NOT NULL DEFAULT 0,
    "ready" BOOLEAN NOT NULL DEFAULT false,
    "person_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "assigned_at" TIMESTAMP(3),
    "assigned_by_id" UUID,
    "patient_id" UUID,
    "clinical_record_id" UUID,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_answer" (
    "id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "entry" INTEGER NOT NULL DEFAULT 0,
    "value" TEXT,
    "answered_by_id" UUID NOT NULL,
    "answered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_answer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_closure" (
    "id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "closed_by_id" UUID NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reactivated_by_id" UUID,
    "reactivated_at" TIMESTAMP(3),

    CONSTRAINT "admission_closure_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "form_template_form_version_key" ON "form_template"("form", "version");

-- CreateIndex
CREATE UNIQUE INDEX "form_section_template_id_position_key" ON "form_section"("template_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "form_question_section_id_position_key" ON "form_question"("section_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "admission_clinical_record_id_key" ON "admission"("clinical_record_id");

-- CreateIndex
CREATE INDEX "admission_assigned_at_idx" ON "admission"("assigned_at");

-- CreateIndex
CREATE INDEX "admission_closed_at_idx" ON "admission"("closed_at");

-- CreateIndex
CREATE INDEX "admission_national_id_idx" ON "admission"("national_id");

-- CreateIndex
CREATE INDEX "admission_patient_id_idx" ON "admission"("patient_id");

-- CreateIndex
CREATE INDEX "admission_answer_admission_id_answered_at_idx" ON "admission_answer"("admission_id", "answered_at");

-- CreateIndex
CREATE INDEX "admission_closure_admission_id_closed_at_idx" ON "admission_closure"("admission_id", "closed_at");

-- AddForeignKey
ALTER TABLE "form_section" ADD CONSTRAINT "form_section_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "form_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_question" ADD CONSTRAINT "form_question_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "form_section"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission" ADD CONSTRAINT "admission_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "form_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission" ADD CONSTRAINT "admission_in_charge_id_fkey" FOREIGN KEY ("in_charge_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission" ADD CONSTRAINT "admission_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission" ADD CONSTRAINT "admission_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission" ADD CONSTRAINT "admission_clinical_record_id_fkey" FOREIGN KEY ("clinical_record_id") REFERENCES "clinical_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_answer" ADD CONSTRAINT "admission_answer_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_answer" ADD CONSTRAINT "admission_answer_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "form_question"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_answer" ADD CONSTRAINT "admission_answer_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_closure" ADD CONSTRAINT "admission_closure_admission_id_fkey" FOREIGN KEY ("admission_id") REFERENCES "admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_closure" ADD CONSTRAINT "admission_closure_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_closure" ADD CONSTRAINT "admission_closure_reactivated_by_id_fkey" FOREIGN KEY ("reactivated_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- What Prisma's schema can't express ────────────────────────────────────

-- An admission either starts a treatment or is closed without starting, and
-- starting one always has a patient, a clinical record and who assigned it.
ALTER TABLE "admission" ADD CONSTRAINT "admission_one_ending"
  CHECK ("assigned_at" IS NULL OR "closed_at" IS NULL);
ALTER TABLE "admission" ADD CONSTRAINT "admission_assigned_complete"
  CHECK (num_nulls("assigned_at", "assigned_by_id", "patient_id", "clinical_record_id") IN (0, 4));

-- One admission in progress per DNI (HU-19, criterion 6; HU-62, criterion 7).
CREATE UNIQUE INDEX "admission_one_in_progress_per_dni" ON "admission"("national_id")
  WHERE "assigned_at" IS NULL AND "closed_at" IS NULL;

-- One closure in force per admission: closing twice at once fails.
CREATE UNIQUE INDEX "admission_closure_one_in_force" ON "admission_closure"("admission_id")
  WHERE "reactivated_at" IS NULL;

-- Answers are only added: the earlier ones stay, with who wrote them and
-- when (ADR-005; HU-16, criterion 3). The photo of the admission relies on it.
CREATE TRIGGER admission_answer_immutable BEFORE UPDATE OR DELETE ON "admission_answer"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER admission_no_delete BEFORE DELETE ON "admission"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();

-- A closure only changes once, to say who reactivated the admission and when.
CREATE TRIGGER admission_closure_no_delete BEFORE DELETE ON "admission_closure"
  FOR EACH ROW EXECUTE FUNCTION forbid_clinical_change();
CREATE TRIGGER admission_closure_immutable BEFORE UPDATE ON "admission_closure"
  FOR EACH ROW WHEN (
    OLD."reactivated_at" IS NOT NULL
    OR (OLD."id", OLD."admission_id", OLD."reason", OLD."closed_by_id", OLD."closed_at")
      IS DISTINCT FROM
      (NEW."id", NEW."admission_id", NEW."reason", NEW."closed_by_id", NEW."closed_at")
  )
  EXECUTE FUNCTION forbid_clinical_change();

-- The forms, version 1 (HU-14, "Campos de cada sección"). PROVISIONAL: the
-- real ones come from Daiana (HU-64), as version 2 in their own migration.
-- Data, so in Spanish.
INSERT INTO "form_template" ("id", "form", "version") VALUES
  (gen_random_uuid(), 'ADULT', 1),
  (gen_random_uuid(), 'CHILD', 1);

INSERT INTO "form_section" ("id", "template_id", "position", "title", "index_title", "required", "judicial_only")
SELECT gen_random_uuid(), t."id", s."position", s."title", s."index_title", s."required", s."judicial_only"
FROM (VALUES
  ('ADULT', 1, 'Identificación y contacto', NULL, true, false),
  ('ADULT', 2, 'Motivo de consulta, síntomas y evolución', 'Motivo, síntomas y evolución', true, false),
  ('ADULT', 3, 'Red vincular y convivencia', NULL, false, false),
  ('ADULT', 4, 'Antecedentes de salud', NULL, false, false),
  ('ADULT', 5, 'Antecedentes familiares', NULL, false, false),
  ('ADULT', 6, 'Historia vital', NULL, false, false),
  ('ADULT', 7, 'Recursos y fortalezas', NULL, false, false),
  ('ADULT', 8, 'Exploración y formulación', NULL, false, false),
  ('ADULT', 9, 'Observaciones', NULL, false, false),
  ('ADULT', 10, 'Datos judiciales', NULL, true, true),
  ('CHILD', 1, 'Identificación y contacto', NULL, true, false),
  ('CHILD', 2, 'Motivo de consulta, síntomas y evolución', 'Motivo, síntomas y evolución', true, false),
  ('CHILD', 3, 'Adultos responsables y referentes', 'Adultos responsables', true, false),
  ('CHILD', 4, 'Convivencia, vínculos y contexto', NULL, false, false),
  ('CHILD', 5, 'Antecedentes de salud', NULL, false, false),
  ('CHILD', 6, 'Historia evolutiva y desarrollo', NULL, false, false),
  ('CHILD', 7, 'Escolaridad', NULL, false, false),
  ('CHILD', 8, 'Exploración y formulación', NULL, false, false),
  ('CHILD', 9, 'Observaciones', NULL, false, false),
  ('CHILD', 10, 'Datos judiciales', NULL, true, true)
) AS s("form", "position", "title", "index_title", "required", "judicial_only")
JOIN "form_template" t ON t."form"::text = s."form" AND t."version" = 1;

INSERT INTO "form_question" ("id", "section_id", "position", "label", "help", "type", "required", "field", "group")
SELECT gen_random_uuid(), s."id",
  -- `position` in the lists below only sorts; numbered again per section.
  row_number() OVER (PARTITION BY s."id" ORDER BY q."position"),
  q."label", q."help", q."type"::"QuestionType", q."required", q."field"::"QuestionField", q."group"::"QuestionGroup"
FROM (VALUES
  -- Identificación y contacto: the same in both forms ('BOTH')…
  ('BOTH', 1, 1, 'Nombre y apellido según documento', NULL, 'SHORT_TEXT', true, 'FULL_NAME', NULL),
  ('BOTH', 1, 2, 'Nombre elegido', NULL, 'SHORT_TEXT', false, 'PREFERRED_NAME', NULL),
  ('BOTH', 1, 3, 'Pronombres', NULL, 'SHORT_TEXT', false, 'PRONOUNS', NULL),
  ('BOTH', 1, 4, 'DNI', NULL, 'SHORT_TEXT', true, 'NATIONAL_ID', NULL),
  ('BOTH', 1, 5, 'Fecha de nacimiento', NULL, 'DATE', true, 'BIRTH_DATE', NULL),
  ('BOTH', 1, 6, 'Teléfono', NULL, 'SHORT_TEXT', true, 'PHONE', NULL),
  ('BOTH', 1, 7, 'Correo electrónico', NULL, 'SHORT_TEXT', false, 'EMAIL', NULL),
  ('BOTH', 1, 8, 'Cobertura de salud', NULL, 'SHORT_TEXT', false, 'HEALTH_INSURANCE', NULL),
  ('BOTH', 1, 9, 'Domicilio', NULL, 'SHORT_TEXT', true, 'ADDRESS', NULL),
  ('BOTH', 1, 10, 'Localidad', NULL, 'SHORT_TEXT', true, 'CITY', NULL),
  ('BOTH', 1, 20, 'Derivada por', 'Institución o profesional que la derivó, y por qué.', 'SHORT_TEXT', false, NULL, NULL),
  ('BOTH', 1, 21, 'Nombre y apellido', NULL, 'SHORT_TEXT', true, 'CONTACT_NAME', 'EMERGENCY_CONTACT'),
  ('BOTH', 1, 22, 'Vínculo', NULL, 'SHORT_TEXT', false, 'CONTACT_RELATIONSHIP', 'EMERGENCY_CONTACT'),
  ('BOTH', 1, 23, 'Teléfono', NULL, 'SHORT_TEXT', true, 'CONTACT_PHONE', 'EMERGENCY_CONTACT'),
  ('BOTH', 1, 24, 'Dirección', NULL, 'SHORT_TEXT', true, 'CONTACT_ADDRESS', 'EMERGENCY_CONTACT'),
  ('BOTH', 1, 30, 'Persona judicializada', 'Suma el apartado "Datos judiciales" y lo vuelve obligatorio.', 'YES_NO', false, 'JUDICIAL', NULL),
  -- …plus four of Infantojuvenil.
  ('CHILD', 1, 11, 'Domicilio actual, si es otro', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 1, 12, 'Nacionalidad', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 1, 13, 'Escuela y curso', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 1, 14, 'Cómo prefiere que nos dirijamos', NULL, 'SHORT_TEXT', false, NULL, NULL),

  ('ADULT', 2, 1, 'Motivo de consulta, en sus palabras', NULL, 'LONG_TEXT', true, 'REASON', NULL),
  ('ADULT', 2, 2, 'Qué espera del espacio', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 2, 3, 'Desde cuándo', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 2, 4, 'Síntomas actuales', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 2, 5, 'Evaluación inicial de seguridad', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 3, 1, 'Con quién vive', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 3, 2, 'Madre, padre o referentes', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 3, 3, 'Pareja', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 3, 4, 'Amistades y personas de apoyo', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 3, 5, 'Genograma', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 1, 'Tratamientos anteriores', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 2, 'Tratamiento psiquiátrico actual', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 3, 'Medicación actual', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 1, 'Antecedentes de salud en la familia', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 2, 'Antecedentes de salud mental en la familia', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 1, 'Infancia y adolescencia', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 2, 'Vida adulta', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 3, 'Estudios y trabajo', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 1, 'Recursos personales', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 2, 'Recursos externos', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 1, 'Hipótesis clínica inicial', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 9, 1, 'Texto libre', NULL, 'LONG_TEXT', false, NULL, NULL),

  ('CHILD', 2, 1, 'Motivo de consulta', NULL, 'LONG_TEXT', true, 'REASON', NULL),
  ('CHILD', 2, 2, 'Quién hace la demanda', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 2, 3, 'Desde cuándo', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 2, 4, 'Síntomas actuales', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 3, 1, 'Nombre y apellido', NULL, 'SHORT_TEXT', true, 'GUARDIAN_NAME', 'LEGAL_GUARDIAN'),
  ('CHILD', 3, 2, 'Vínculo', NULL, 'SHORT_TEXT', true, 'GUARDIAN_RELATIONSHIP', 'LEGAL_GUARDIAN'),
  ('CHILD', 3, 3, 'Teléfono', NULL, 'SHORT_TEXT', true, 'GUARDIAN_PHONE', 'LEGAL_GUARDIAN'),
  ('CHILD', 3, 4, 'Otros referentes', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 4, 1, 'Con quién vive', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 4, 2, 'Vínculos significativos', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 5, 1, 'Tratamientos anteriores', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 5, 2, 'Medicación actual', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 6, 1, 'Embarazo y nacimiento', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 6, 2, 'Desarrollo', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 7, 1, 'Trayectoria escolar', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 8, 1, 'Hipótesis clínica inicial', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 9, 1, 'Texto libre', NULL, 'LONG_TEXT', false, NULL, NULL),

  ('BOTH', 10, 1, 'Carátula del expediente', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('BOTH', 10, 2, 'Juzgado', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('BOTH', 10, 3, 'Intervinientes', NULL, 'LONG_TEXT', true, NULL, NULL),
  ('BOTH', 10, 4, 'La causa está cerrada', NULL, 'YES_NO', false, NULL, NULL),
  ('BOTH', 10, 5, 'Observaciones', NULL, 'LONG_TEXT', false, NULL, NULL)
) AS q("form", "section", "position", "label", "help", "type", "required", "field", "group")
JOIN "form_template" t ON q."form" IN (t."form"::text, 'BOTH') AND t."version" = 1
JOIN "form_section" s ON s."template_id" = t."id" AND s."position" = q."section";
