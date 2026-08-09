-- AlterTable
ALTER TABLE "jobs"
ADD COLUMN "scheduled_at" TIMESTAMP(3);

-- Backfill original scheduling intent only for jobs that are still scheduled.
-- RETRYING jobs are intentionally excluded because their available_at value
-- may already represent retry backoff rather than the originally requested
-- execution time.
UPDATE "jobs"
SET "scheduled_at" = "available_at"
WHERE
  "status" = 'SCHEDULED'
  AND "scheduled_at" IS NULL;