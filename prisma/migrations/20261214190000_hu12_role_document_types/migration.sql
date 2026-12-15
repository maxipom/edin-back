-- CreateEnum
CREATE TYPE "DocumentSigner" AS ENUM ('MEMBER', 'DIRECTION');

-- CreateEnum
CREATE TYPE "DocumentScope" AS ENUM ('PROFESSIONAL', 'INSTITUTIONAL');

-- CreateTable
CREATE TABLE "document_type" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "DocumentScope" NOT NULL DEFAULT 'PROFESSIONAL',
    "signers" "DocumentSigner"[],
    "expires" BOOLEAN NOT NULL,
    "position" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_document_type" (
    "role_id" UUID NOT NULL,
    "document_type_id" UUID NOT NULL,

    CONSTRAINT "role_document_type_pkey" PRIMARY KEY ("role_id","document_type_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_type_name_key" ON "document_type"("name");

-- CreateIndex
CREATE INDEX "role_document_type_document_type_id_idx" ON "role_document_type"("document_type_id");

-- AddForeignKey
ALTER TABLE "role_document_type" ADD CONSTRAINT "role_document_type_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_document_type" ADD CONSTRAINT "role_document_type_document_type_id_fkey" FOREIGN KEY ("document_type_id") REFERENCES "document_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Base document types (HU-12). Data, in Spanish; editable later.
INSERT INTO "document_type" ("id", "name", "signers", "expires", "position", "updated_at") VALUES
  (gen_random_uuid(), 'Acuerdo de trabajo', ARRAY['MEMBER', 'DIRECTION']::"DocumentSigner"[], false, 1, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Título profesional', ARRAY[]::"DocumentSigner"[], false, 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Matrícula', ARRAY[]::"DocumentSigner"[], false, 3, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Constancia de ARCA', ARRAY[]::"DocumentSigner"[], true, 4, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Seguro de mala praxis', ARRAY[]::"DocumentSigner"[], true, 5, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Apto psicofísico', ARRAY[]::"DocumentSigner"[], true, 6, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Certificado de vacunación', ARRAY[]::"DocumentSigner"[], false, 7, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;

-- Initial required documents of the base roles. Dirección edits them from
-- "Roles y permisos".
INSERT INTO "role_document_type" ("role_id", "document_type_id")
SELECT r."id", d."id"
FROM (VALUES
  ('DIRECTION', 'Acuerdo de trabajo'),
  ('DIRECTION', 'Título profesional'),
  ('DIRECTION', 'Matrícula'),
  ('DIRECTION', 'Constancia de ARCA'),
  ('Coordinación', 'Acuerdo de trabajo'),
  ('Coordinación', 'Título profesional'),
  ('Coordinación', 'Matrícula'),
  ('Coordinación', 'Constancia de ARCA'),
  ('THERAPIST', 'Acuerdo de trabajo'),
  ('THERAPIST', 'Título profesional'),
  ('THERAPIST', 'Matrícula'),
  ('THERAPIST', 'Constancia de ARCA'),
  ('THERAPIST', 'Seguro de mala praxis'),
  ('Admisión', 'Acuerdo de trabajo'),
  ('Admisión', 'Título profesional'),
  ('Admisión', 'Constancia de ARCA'),
  ('Secretaría', 'Acuerdo de trabajo'),
  ('Secretaría', 'Constancia de ARCA')
) AS p("role", "document")
JOIN "role" r ON p."role" = COALESCE(r."key"::text, r."name")
JOIN "document_type" d ON d."name" = p."document"
ON CONFLICT DO NOTHING;
