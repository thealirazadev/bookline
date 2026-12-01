import { prisma } from "@/lib/db";
import { backoffDelayMs } from "@/lib/jobs/backoff";
import { logger } from "@/lib/logger";
import type { BookingNotification, NotificationKind } from "./notifications";
import type { Audience } from "./templates";

/** First retry delay; doubles per failed attempt up to the cap. */
export const EMAIL_RETRY_BASE_MS = 60_000;
export const EMAIL_RETRY_MAX_MS = 60 * 60_000;
/**
 * Attempts (the original send included) before a booking email is abandoned:
 * 1, 2, 4, 8, 16, 32 and 60 minutes of backoff, about two hours in all.
 */
export const EMAIL_MAX_ATTEMPTS = 8;

/** Delay before the next try after `attempts` failed attempts. */
export function emailRetryDelayMs(attempts: number): number {
  return backoffDelayMs(attempts, {
    baseMs: EMAIL_RETRY_BASE_MS,
    maxMs: EMAIL_RETRY_MAX_MS,
  });
}

/**
 * Queue the copies of a booking email that the relay refused. Only the
 * booking, kind, side and SEQUENCE are stored, never the rendered message, so
 * no manage link or invitee detail is copied into another table; the retry job
 * re-renders from the booking. Never throws: a failure to queue is logged and
 * the caller still reports the email as pending.
 */
export async function scheduleEmailRetries(
  kind: NotificationKind,
  notification: BookingNotification,
  audiences: readonly Audience[],
  now: Date = new Date(),
): Promise<void> {
  try {
    const booking = await prisma.booking.findUnique({
      where: { icsUid: notification.icsUid },
      select: { id: true },
    });
    if (!booking) return;

    const nextAttemptAt = new Date(now.getTime() + emailRetryDelayMs(1));
    await prisma.emailRetry.createMany({
      data: audiences.map((audience) => ({
        bookingId: booking.id,
        kind,
        audience,
        icsSequence: notification.icsSequence,
        attempts: 1,
        nextAttemptAt,
      })),
      skipDuplicates: true,
    });
    logger.warn({
      event: "email.retry_scheduled",
      bookingId: booking.id,
      kind,
      audiences: audiences.join(","),
      nextAttemptAt: nextAttemptAt.toISOString(),
    });
  } catch (error) {
    logger.error({
      event: "email.retry_schedule_failed",
      kind,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
