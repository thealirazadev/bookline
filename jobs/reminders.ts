import { pathToFileURL } from "node:url";
import { prisma } from "@/lib/db";
import { sendReminderEmail } from "@/lib/email/notifications";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { loadBookingContext } from "@/lib/queries/bookings";
import { manageUrl } from "@/lib/tokens";

/** How long a claimed reminder is held before another run may take it over. */
export const REMINDER_LEASE_MS = 10 * 60_000;
/** First retry delay after a failed send; doubles per failure up to the cap. */
export const REMINDER_RETRY_BASE_MS = 60_000;
export const REMINDER_RETRY_MAX_MS = 30 * 60_000;
/** Reminders claimed per statement, so a backlog is worked in bounded leases. */
export const REMINDER_BATCH_SIZE = 50;

/**
 * Delay before the next attempt after `failures` consecutive failed sends:
 * 1, 2, 4, 8, 16, then 30 minutes. Retries stop on their own once the booking
 * starts, because only future bookings are ever claimed.
 */
export function reminderRetryDelayMs(failures: number): number {
  const exponent = Math.max(0, failures - 1);
  return Math.min(
    REMINDER_RETRY_BASE_MS * 2 ** Math.min(exponent, 30),
    REMINDER_RETRY_MAX_MS,
  );
}

type SendOutcome = "sent" | "failed" | "skipped";

interface ClaimedReminder {
  id: string;
  reminderAttempts: number;
  /** The start this lease reminds about; every later write is guarded on it. */
  startUtc: Date;
}

async function sendReminderFor(claim: ClaimedReminder): Promise<SendOutcome> {
  const booking = await loadBookingContext(claim.id);
  // Cancelled (or deleted) between the claim and here: nothing to remind.
  if (!booking || booking.status !== "confirmed") return "skipped";
  // Rescheduled between the claim and here. The reschedule reset the reminder
  // state for the new start, so the row is claimable again and the reminder
  // for the new time goes out under that fresh claim, not this stale one.
  if (booking.startUtc.getTime() !== claim.startUtc.getTime()) return "skipped";

  const url = manageUrl(env.APP_BASE_URL, booking.id, env.LINK_TOKEN_SECRET);
  const ok = await sendReminderEmail({
    icsUid: booking.icsUid,
    icsSequence: booking.icsSequence,
    eventTypeName: booking.eventType.name,
    startUtc: booking.startUtc,
    endUtc: booking.endUtc,
    invitee: {
      name: booking.inviteeName,
      email: booking.inviteeEmail,
      timezone: booking.inviteeTimezone,
    },
    host: {
      name: booking.host.name,
      email: booking.host.email,
      timezone: booking.host.timezone,
    },
    manageUrl: url,
  });
  return ok ? "sent" : "failed";
}

/**
 * Lease up to one batch of due reminders. A row is claimable while it has no
 * reminderSentAt and its reminderNextAttemptAt (lease or backoff) has passed.
 * SKIP LOCKED plus the re-checked WHERE means two concurrent runs never lease
 * the same row; the lease is a timestamp, so a process that dies mid-send only
 * delays that reminder until the lease runs out instead of losing it.
 */
async function claimBatch(now: Date): Promise<ClaimedReminder[]> {
  const leaseUntil = new Date(now.getTime() + REMINDER_LEASE_MS);
  return prisma.$queryRaw<ClaimedReminder[]>`
    WITH due AS (
      SELECT b.id
      FROM "Booking" AS b
      JOIN "EventType" AS e ON e.id = b."eventTypeId"
      WHERE b."reminderSentAt" IS NULL
        AND (b."reminderNextAttemptAt" IS NULL OR b."reminderNextAttemptAt" <= ${now})
        AND b.status = 'confirmed'
        AND e."reminderLeadMin" > 0
        AND b."startUtc" > ${now}
        AND b."startUtc" <= ${now} + make_interval(mins => e."reminderLeadMin")
      ORDER BY b."startUtc"
      LIMIT ${REMINDER_BATCH_SIZE}
      FOR UPDATE OF b SKIP LOCKED
    )
    UPDATE "Booking" AS b
    SET "reminderNextAttemptAt" = ${leaseUntil}
    FROM due
    WHERE b.id = due.id
    RETURNING b.id, b."reminderAttempts", b."startUtc"
  `;
}

/**
 * Record delivery. Guarded on the start the reminder was about: if the
 * booking was rescheduled while the send was in flight, the row now describes
 * a new time that has not been reminded, so it is left for the next claim.
 * Returns whether the row was marked.
 */
async function markSent(claim: ClaimedReminder, at: Date): Promise<boolean> {
  const { count } = await prisma.booking.updateMany({
    where: { id: claim.id, reminderSentAt: null, startUtc: claim.startUtc },
    data: {
      reminderSentAt: at,
      reminderAttempts: 0,
      reminderNextAttemptAt: null,
    },
  });
  return count > 0;
}

async function scheduleRetry(claim: ClaimedReminder, now: Date): Promise<Date> {
  const failures = claim.reminderAttempts + 1;
  const nextAttemptAt = new Date(
    now.getTime() + reminderRetryDelayMs(failures),
  );
  // Same guard as markSent: a failure for the old start must not push back
  // the first attempt for a new one.
  await prisma.booking.updateMany({
    where: { id: claim.id, reminderSentAt: null, startUtc: claim.startUtc },
    data: { reminderAttempts: failures, reminderNextAttemptAt: nextAttemptAt },
  });
  return nextAttemptAt;
}

/**
 * Lease and send due reminders, batch by batch. Delivery is at-least-once: a
 * reminder is marked sent only after the mailer accepts it. A failed send (or
 * any error while handling one booking) is pushed back with exponential
 * backoff rather than retried every tick, and never stops the rest of the
 * batch. A crash between the lease and the mark leaves the row leased, so the
 * first run after the lease expires picks it up again.
 */
export async function runReminders(now: Date = new Date()): Promise<number> {
  let sent = 0;
  // A booking is claimed once per run (again only if a reschedule resets it
  // mid-run), so the loop ends even if every send in a batch fails: failed
  // rows are pushed into the future.
  for (;;) {
    const claimed = await claimBatch(now);
    for (const claim of claimed) {
      let outcome: SendOutcome;
      try {
        outcome = await sendReminderFor(claim);
      } catch (error) {
        logger.error({
          event: "reminder.error",
          bookingId: claim.id,
          message: error instanceof Error ? error.message : String(error),
        });
        outcome = "failed";
      }

      try {
        if (outcome === "sent") {
          const marked = await markSent(claim, now);
          sent += 1;
          logger.info({
            event: marked ? "reminder.sent" : "reminder.superseded",
            bookingId: claim.id,
          });
        } else if (outcome === "failed") {
          const nextAttemptAt = await scheduleRetry(claim, now);
          logger.warn({
            event: "reminder.retry",
            bookingId: claim.id,
            attempt: claim.reminderAttempts + 1,
            nextAttemptAt: nextAttemptAt.toISOString(),
          });
        }
      } catch (error) {
        // The lease still stands, so the row is retried once it expires.
        logger.error({
          event: "reminder.state_error",
          bookingId: claim.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (claimed.length < REMINDER_BATCH_SIZE) return sent;
  }
}

let running = false;
let timer: NodeJS.Timeout | null = null;

/** Start the in-process 60s reminder loop (Node runtime only). */
export function startReminderLoop(): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return; // skip if the previous tick is still working
    running = true;
    runReminders()
      .catch((error: unknown) => {
        logger.error({
          event: "reminder.loop_error",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
      });
  }, 60_000);
}

// Allow `tsx jobs/reminders.ts` (npm run reminders:once) to run one pass.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runReminders()
    .then((count) => {
      logger.info({ event: "reminder.once", code: `SENT_${count}` });
    })
    .catch((error: unknown) => {
      logger.error({
        event: "reminder.once_error",
        message: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
