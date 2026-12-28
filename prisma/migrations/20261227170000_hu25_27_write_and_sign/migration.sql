-- HU-25, HU-26, HU-27 · Writing and signing evolutions: the template and the
-- version of a draft, when the password was typed in a session, and the wrong
-- passwords typed when signing (apart from the login ones).

-- CreateEnum
CREATE TYPE "EvolutionFormat" AS ENUM ('INTEGRATIVE', 'FREE_TEXT');

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "signing_failed_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "signing_locked_at" TIMESTAMP(3);

-- AlterTable. The default only fills the rows there already are: signed ones
-- can't be updated one by one (trigger evolution_signed_immutable).
ALTER TABLE "evolution" ADD COLUMN     "format" "EvolutionFormat" NOT NULL DEFAULT 'INTEGRATIVE',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "evolution" ALTER COLUMN "format" DROP DEFAULT;

-- AlterTable. Sessions already open keep it null: their first signature asks
-- for the password.
ALTER TABLE "session" ADD COLUMN     "password_verified_at" TIMESTAMP(3);
