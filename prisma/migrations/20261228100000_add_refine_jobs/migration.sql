-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'REFINE_3D';

-- AlterTable
ALTER TABLE "Job" ADD COLUMN "progress" TEXT;
ALTER TABLE "Job" ADD COLUMN "payload" JSONB;
