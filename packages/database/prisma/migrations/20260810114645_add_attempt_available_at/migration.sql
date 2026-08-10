-- AlterTable
ALTER TABLE "job_attempts"
ADD COLUMN "available_at" TIMESTAMP(3);

-- Existing execution attempts predate queue-latency tracking and therefore
-- do not have a reliable historical eligibility timestamp. Backfill them with
-- started_at so legacy records represent a conservative zero-latency baseline
-- instead of deriving potentially incorrect values from the mutable Job row.
UPDATE "job_attempts"
SET "available_at" = "started_at"
WHERE "available_at" IS NULL;

-- New attempts must always record the eligibility timestamp that applied when
-- they were claimed so queue latency can be calculated accurately.
ALTER TABLE "job_attempts"
ALTER COLUMN "available_at" SET NOT NULL;