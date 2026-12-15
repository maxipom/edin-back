-- HU-10 · Gestionar roles: description, soft delete, a fixed key for the
-- roles the code relies on, and a normalized name to keep names unique
-- regardless of case and accents.

-- CreateEnum
CREATE TYPE "RoleKey" AS ENUM ('DIRECTION', 'THERAPIST');

-- AlterTable: name_key and updated_at are filled below before they become required.
ALTER TABLE "role" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "key" "RoleKey",
ADD COLUMN     "name_key" TEXT,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "home_path" DROP NOT NULL;

-- Base roles (HU-10, criterion 2). Data, so in Spanish. Existing rows (from
-- the development seed) keep their id and get the new columns.
INSERT INTO "role" ("id", "name", "priority", "home_path") VALUES
  (gen_random_uuid(), 'Dirección', 1, '/dashboard'),
  (gen_random_uuid(), 'Coordinación', 2, '/team'),
  (gen_random_uuid(), 'Terapeuta', 3, '/my-patients'),
  (gen_random_uuid(), 'Admisión', 4, NULL),
  (gen_random_uuid(), 'Secretaría', 5, NULL)
ON CONFLICT ("name") DO NOTHING;

UPDATE "role" SET "key" = 'DIRECTION', "description" = 'Administra el equipo, los roles y ve todo el centro.' WHERE "name" = 'Dirección';
UPDATE "role" SET "description" = 'Supervisa casos y acompaña al equipo clínico.' WHERE "name" = 'Coordinación';
UPDATE "role" SET "key" = 'THERAPIST', "description" = 'Atiende pacientes y escribe sus historias clínicas.' WHERE "name" = 'Terapeuta';
UPDATE "role" SET "description" = 'Hace las admisiones de pacientes nuevos.' WHERE "name" = 'Admisión';
UPDATE "role" SET "description" = 'Gestiona documentación y tareas administrativas.' WHERE "name" = 'Secretaría';

-- Same normalization as roleNameKey() in src/roles/role-name.ts.
UPDATE "role" SET "name_key" = translate(lower(btrim("name")), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc');

ALTER TABLE "role" ALTER COLUMN "name_key" SET NOT NULL;
ALTER TABLE "role" ALTER COLUMN "updated_at" DROP DEFAULT;

-- CreateIndex
CREATE UNIQUE INDEX "role_name_key_key" ON "role"("name_key");

-- CreateIndex
CREATE UNIQUE INDEX "role_key_key" ON "role"("key");
