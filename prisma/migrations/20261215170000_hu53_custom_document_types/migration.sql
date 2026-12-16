-- HU-53 · Agregar tipo de documento: the types that come with the system
-- are marked, and names are unique regardless of case and accents among
-- active types (name_key is null once a type is deleted, HU-54).

-- AlterTable
ALTER TABLE "document_type" ADD COLUMN     "is_system" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "name_key" TEXT;

-- Every type that exists so far came with the HU-12 migration.
UPDATE "document_type" SET "is_system" = true;

-- Same normalization as nameKey() in src/common/name-key.ts.
UPDATE "document_type" SET "name_key" = translate(lower(btrim("name")), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')
WHERE "active";

-- DropIndex
DROP INDEX "document_type_name_key";

-- CreateIndex
CREATE UNIQUE INDEX "document_type_name_key_key" ON "document_type"("name_key");
