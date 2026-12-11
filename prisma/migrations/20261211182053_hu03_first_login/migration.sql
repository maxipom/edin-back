-- CreateTable
CREATE TABLE "terms_version" (
    "id" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "terms_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "terms_acceptance" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "terms_version_id" UUID NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "user_agent" TEXT,

    CONSTRAINT "terms_acceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "terms_version_version_key" ON "terms_version"("version");

-- CreateIndex
CREATE UNIQUE INDEX "terms_acceptance_user_id_terms_version_id_key" ON "terms_acceptance"("user_id", "terms_version_id");

-- AddForeignKey
ALTER TABLE "terms_acceptance" ADD CONSTRAINT "terms_acceptance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptance" ADD CONSTRAINT "terms_acceptance_terms_version_id_fkey" FOREIGN KEY ("terms_version_id") REFERENCES "terms_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- First version of the terms (HU-03, seed data for every environment).
-- Provisional text from the design; the final one is pending legal review.
-- A new text goes in a new migration as a new row (never an UPDATE).
INSERT INTO "terms_version" ("id", "version", "text") VALUES (
  gen_random_uuid(),
  '2026-12-11',
  E'Declaro que soy la persona titular de esta cuenta y que la firma electrónica que realice en EDIN tiene validez como manifestación de mi voluntad, en los términos de la Ley 25.506.\n\nMi contraseña es personal e intransferible. Me comprometo a no compartirla y a avisar a la dirección del centro si sospecho que alguien más la conoce.\n\nCada firma queda registrada con la fecha, la hora y el dispositivo desde el que la realicé.\n\n[Texto definitivo a revisar con el asesor legal del centro.]'
);
