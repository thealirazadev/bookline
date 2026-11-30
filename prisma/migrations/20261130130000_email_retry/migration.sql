-- CreateTable
CREATE TABLE "EmailRetry" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "icsSequence" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailRetry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailRetry_nextAttemptAt_idx" ON "EmailRetry"("nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailRetry_bookingId_kind_audience_icsSequence_key" ON "EmailRetry"("bookingId", "kind", "audience", "icsSequence");

-- AddForeignKey
ALTER TABLE "EmailRetry" ADD CONSTRAINT "EmailRetry_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Constrain the enum-like columns, as IntakeQuestion.type is.
ALTER TABLE "EmailRetry" ADD CONSTRAINT "EmailRetry_kind_check"
    CHECK ("kind" IN ('confirmation', 'cancellation', 'reschedule'));
ALTER TABLE "EmailRetry" ADD CONSTRAINT "EmailRetry_audience_check"
    CHECK ("audience" IN ('invitee', 'host'));
