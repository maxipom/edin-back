-- HU-11 · Asignar permisos a roles: the permission catalog and what each
-- role has. The initial matrix is a proposal to confirm with the center;
-- Dirección can change it from "Roles y permisos".

-- CreateEnum
CREATE TYPE "PermissionCode" AS ENUM ('team.view', 'team.manage', 'roles.manage', 'records.treat', 'records.view_all', 'admissions.register', 'patients.assign', 'patients.registry', 'records.copy_request', 'records.copy_issue', 'documents.own', 'documents.files', 'documents.institutional', 'supervisions.register', 'dashboard.view');

-- CreateTable
CREATE TABLE "role_permission" (
    "role_id" UUID NOT NULL,
    "permission" "PermissionCode" NOT NULL,

    CONSTRAINT "role_permission_pkey" PRIMARY KEY ("role_id","permission")
);

-- AddForeignKey
ALTER TABLE "role_permission" ADD CONSTRAINT "role_permission_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Initial permissions of the base roles. Dirección has all of them.
INSERT INTO "role_permission" ("role_id", "permission")
SELECT r."id", p."permission"::"PermissionCode"
FROM "role" r
JOIN (VALUES
  ('DIRECTION', 'team.view'), ('DIRECTION', 'team.manage'), ('DIRECTION', 'roles.manage'),
  ('DIRECTION', 'records.treat'), ('DIRECTION', 'records.view_all'), ('DIRECTION', 'admissions.register'),
  ('DIRECTION', 'patients.assign'), ('DIRECTION', 'patients.registry'), ('DIRECTION', 'records.copy_request'),
  ('DIRECTION', 'records.copy_issue'), ('DIRECTION', 'documents.own'), ('DIRECTION', 'documents.files'),
  ('DIRECTION', 'documents.institutional'), ('DIRECTION', 'supervisions.register'), ('DIRECTION', 'dashboard.view'),
  ('Coordinación', 'team.view'), ('Coordinación', 'records.view_all'), ('Coordinación', 'patients.registry'),
  ('Coordinación', 'documents.own'), ('Coordinación', 'documents.files'), ('Coordinación', 'supervisions.register'),
  ('THERAPIST', 'records.treat'), ('THERAPIST', 'records.copy_request'), ('THERAPIST', 'documents.own'),
  ('THERAPIST', 'supervisions.register'),
  ('Admisión', 'admissions.register'), ('Admisión', 'patients.registry'), ('Admisión', 'documents.own'),
  ('Secretaría', 'documents.own'), ('Secretaría', 'documents.institutional'), ('Secretaría', 'patients.registry')
) AS p("role", "permission")
  ON p."role" = COALESCE(r."key"::text, r."name")
ON CONFLICT DO NOTHING;
