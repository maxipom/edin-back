-- HU-13 · Gestionar áreas: a normalized name to keep names unique regardless
-- of case and accents, and the initial areas of the center.

-- AlterTable: name_key is filled below before it becomes required.
ALTER TABLE "area" ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "name_key" TEXT,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Initial areas (criterion 2). Data, so in Spanish. Rows from the
-- development seed keep their id.
INSERT INTO "area" ("id", "name") VALUES
  (gen_random_uuid(), 'Psicología'),
  (gen_random_uuid(), 'Psicopedagogía'),
  (gen_random_uuid(), 'Neurocognitiva'),
  (gen_random_uuid(), 'Orientación familiar')
ON CONFLICT ("name") DO NOTHING;

-- Same normalization as nameKey() in src/common/name-key.ts.
UPDATE "area" SET "name_key" = translate(lower(btrim("name")), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc');

ALTER TABLE "area" ALTER COLUMN "name_key" SET NOT NULL;
ALTER TABLE "area" ALTER COLUMN "updated_at" DROP DEFAULT;

-- CreateIndex
CREATE UNIQUE INDEX "area_name_key_key" ON "area"("name_key");
