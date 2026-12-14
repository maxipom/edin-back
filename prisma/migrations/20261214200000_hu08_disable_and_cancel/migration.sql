-- AlterEnum
ALTER TYPE "UserStatus" ADD VALUE 'INVITATION_CANCELLED';

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "disabled_at" TIMESTAMP(3);

