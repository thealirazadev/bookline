-- Reminder claims become leases with retry backoff (see docs/decisions.md 14).
-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "reminderAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reminderNextAttemptAt" TIMESTAMPTZ(3);
