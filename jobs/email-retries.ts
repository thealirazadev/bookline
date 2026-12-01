import { pathToFileURL } from "node:url";
import { prisma } from "@/lib/db";
import { sendMail } from "@/lib/email/mailer";
import {
  renderNotification,
  type BookingNotification,
  type NotificationKind,
} from "@/lib/email/notifications";
import { EMAIL_MAX_ATTEMPTS, emailRetryDelayMs } from "@/lib/email/retries";
import type { Audience } from "@/lib/email/templates";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { manageUrl } from "@/lib/tokens";

/** How long a claimed retry is held before another run may take it over. */
export const EMAIL_RETRY_LEASE_MS = 10 * 60_000;
/** Retries claimed per statement. */
export const EMAIL_RETRY_BATCH_SIZE = 50;

interface ClaimedRetry {
  id: string;
  bookingId: string;
  kind: NotificationKind;
  audience: Audience;
  icsSequence: number;
  attempts: number;
}

type RetryOutcome = "sent" | "failed" | "superseded" | "expired";

/**
 * Lease one batch of due retries. Like the reminder claim, SKIP LOCKED plus
 * the re-checked WHERE keeps two runs off the same row, and a crashed run's
 * lease simply lapses.
 */
async function claimBatch(now: Date): Promise<ClaimedRetry[]> {
  const leaseUntil = new Date(now.getTime() + EMAIL_RETRY_LEASE_MS);
  return prisma.$queryRaw<ClaimedRetry[]>`
    WITH due AS (
      SELECT id
      FROM "EmailRetry"
      WHERE "nextAttemptAt" <= ${now}
      ORDER BY "nextAttemptAt"
      LIMIT ${EMAIL_RETRY_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "EmailRetry" AS r
    SET "nextAttemptAt" = ${leaseUntil}
    FROM due
    WHERE r.id = due.id
    RETURNING r.id, r."bookingId", r.kind, r.audience, r."icsSequence", r.attempts
  `;
}

async function retryOne(retry: ClaimedRetry, now: Date): Promise<RetryOutcome> {
  const booking = await prisma.booking.findUnique({
    where: { id: retry.bookingId },
    include: {
      eventType: { select: { name: true } },
      host: { select: { name: true, email: true, timezone: true } },
      answers: {
        orderBy: { order: "asc" },
        select: { label: true, value: true },
      },
    },
  });

  // Any later reschedule or cancel bumped SEQUENCE and sent its own invite,
  // which replaces this one in the recipient's calendar; sending the older
  // message now would show stale times or undo the newer state.
  const expectedStatus =
    retry.kind === "cancellation" ? "cancelled" : "confirmed";
  if (
    !booking ||
    booking.icsSequence !== retry.icsSequence ||
    booking.status !== expectedStatus
  ) {
    return "superseded";
  }
  if (booking.startUtc.getTime() <= now.getTime()) return "expired";

  const notification: BookingNotification = {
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
    host: booking.host,
    manageUrl: manageUrl(env.APP_BASE_URL, booking.id, env.LINK_TOKEN_SECRET),
    // The first send carries intake answers only on the confirmation.
    answers: retry.kind === "confirmation" ? booking.answers : undefined,
  };
  const ok = await sendMail(
    renderNotification(
      retry.kind,
      retry.audience,
      notification,
      booking.cancelReason ?? undefined,
    ),
  );
  return ok ? "sent" : "failed";
}

async function settle(
  retry: ClaimedRetry,
  outcome: RetryOutcome,
  now: Date,
): Promise<void> {
  const fields = {
    bookingId: retry.bookingId,
    kind: retry.kind,
    audience: retry.audience,
  };
  if (outcome !== "failed") {
    await prisma.emailRetry.deleteMany({ where: { id: retry.id } });
    if (outcome === "sent") {
      logger.info({
        event: "email.retry_sent",
        ...fields,
        attempt: retry.attempts + 1,
      });
    } else {
      logger.info({
        event: "email.retry_dropped",
        ...fields,
        code: outcome.toUpperCase(),
      });
    }
    return;
  }

  const attempts = retry.attempts + 1;
  if (attempts >= EMAIL_MAX_ATTEMPTS) {
    await prisma.emailRetry.deleteMany({ where: { id: retry.id } });
    logger.error({ event: "email.abandoned", ...fields, attempt: attempts });
    return;
  }
  const nextAttemptAt = new Date(now.getTime() + emailRetryDelayMs(attempts));
  await prisma.emailRetry.updateMany({
    where: { id: retry.id },
    data: { attempts, nextAttemptAt },
  });
  logger.warn({
    event: "email.retry_failed",
    ...fields,
    attempt: attempts,
    nextAttemptAt: nextAttemptAt.toISOString(),
  });
}

/**
 * Re-send booking emails the relay refused, batch by batch. Each due retry is
 * re-rendered from the booking and sent to its one side; a success, or a
 * booking that has moved on since, removes the row, and a failure backs off
 * exponentially until EMAIL_MAX_ATTEMPTS. Returns the number delivered.
 */
export async function runEmailRetries(now: Date = new Date()): Promise<number> {
  let sent = 0;
  for (;;) {
    const claimed = await claimBatch(now);
    for (const retry of claimed) {
      let outcome: RetryOutcome;
      try {
        outcome = await retryOne(retry, now);
      } catch (error) {
        logger.error({
          event: "email.retry_error",
          bookingId: retry.bookingId,
          message: error instanceof Error ? error.message : String(error),
        });
        outcome = "failed";
      }
      try {
        await settle(retry, outcome, now);
        if (outcome === "sent") sent += 1;
      } catch (error) {
        // The lease still stands, so the row is picked up once it expires.
        logger.error({
          event: "email.retry_state_error",
          bookingId: retry.bookingId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (claimed.length < EMAIL_RETRY_BATCH_SIZE) return sent;
  }
}

let running = false;
let timer: NodeJS.Timeout | null = null;

/** Start the in-process 60s email retry loop (Node runtime only). */
export function startEmailRetryLoop(): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return; // skip if the previous tick is still working
    running = true;
    runEmailRetries()
      .catch((error: unknown) => {
        logger.error({
          event: "email.retry_loop_error",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
      });
  }, 60_000);
}

// Allow `tsx jobs/email-retries.ts` (npm run emails:once) to run one pass.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runEmailRetries()
    .then((count) => {
      logger.info({ event: "email.retry_once", code: `SENT_${count}` });
    })
    .catch((error: unknown) => {
      logger.error({
        event: "email.retry_once_error",
        message: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
