import { buildInviteIcs, type InviteBooking } from "@/lib/ics/invite";
import type { CalendarMethod } from "@/lib/ics/writer";
import { sendMail, type MailAttachment, type OutgoingMail } from "./mailer";
import { scheduleEmailRetries } from "./retries";
import {
  cancellationEmail,
  confirmationEmail,
  reminderEmail,
  rescheduleEmail,
  type Audience,
  type BookingEmailData,
  type RenderedEmail,
} from "./templates";

export type EmailStatus = "sent" | "pending";

export interface BookingNotification {
  icsUid: string;
  icsSequence: number;
  eventTypeName: string;
  startUtc: Date;
  endUtc: Date;
  invitee: { name: string; email: string; timezone: string };
  host: { name: string; email: string; timezone: string };
  manageUrl: string;
  answers?: { label: string; value: string }[];
}

function emailData(notification: BookingNotification): BookingEmailData {
  return {
    eventTypeName: notification.eventTypeName,
    inviteeName: notification.invitee.name,
    inviteeEmail: notification.invitee.email,
    hostName: notification.host.name,
    startUtc: notification.startUtc,
    endUtc: notification.endUtc,
    manageUrl: notification.manageUrl,
    answers: notification.answers,
  };
}

function icsAttachment(
  notification: BookingNotification,
  method: CalendarMethod,
): MailAttachment {
  const invite: InviteBooking = {
    icsUid: notification.icsUid,
    icsSequence: notification.icsSequence,
    startUtc: notification.startUtc,
    endUtc: notification.endUtc,
    eventTypeName: notification.eventTypeName,
    inviteeName: notification.invitee.name,
    inviteeEmail: notification.invitee.email,
    hostName: notification.host.name,
    hostEmail: notification.host.email,
    manageUrl: notification.manageUrl,
    answers: notification.answers,
  };
  return {
    filename: "invite.ics",
    content: buildInviteIcs(invite, method),
    contentType: `text/calendar; charset=utf-8; method=${method}`,
  };
}

/** The booking emails that go to both sides and are retried on failure. */
export type NotificationKind = "confirmation" | "cancellation" | "reschedule";

/**
 * Render one side's copy of a booking email, with its .ics attachment. Used
 * for the first send and, re-rendered from the booking, for every retry.
 */
export function renderNotification(
  kind: NotificationKind,
  audience: Audience,
  notification: BookingNotification,
  reason?: string,
): OutgoingMail {
  const data = emailData(notification);
  const side = audience === "host" ? notification.host : notification.invitee;
  let email: RenderedEmail;
  switch (kind) {
    case "confirmation":
      email = confirmationEmail(data, side.timezone, audience);
      break;
    case "cancellation":
      email = cancellationEmail(data, side.timezone, audience, reason);
      break;
    case "reschedule":
      email = rescheduleEmail(data, side.timezone, audience);
      break;
  }
  const method: CalendarMethod = kind === "cancellation" ? "CANCEL" : "REQUEST";
  return {
    to: side.email,
    ...email,
    attachments: [icsAttachment(notification, method)],
  };
}

const AUDIENCES: readonly Audience[] = ["invitee", "host"];

async function sendBoth(
  kind: NotificationKind,
  notification: BookingNotification,
  reason?: string,
): Promise<EmailStatus> {
  const results = await Promise.all(
    AUDIENCES.map((audience) =>
      sendMail(renderNotification(kind, audience, notification, reason)),
    ),
  );
  const failed = AUDIENCES.filter((_, index) => !results[index]);
  if (failed.length === 0) return "sent";

  // The booking change is already committed; queue the refused copies so the
  // retry job delivers them once the relay recovers.
  await scheduleEmailRetries(kind, notification, failed);
  return "pending";
}

export async function sendConfirmationEmails(
  notification: BookingNotification,
): Promise<EmailStatus> {
  return sendBoth("confirmation", notification);
}

export async function sendCancellationEmails(
  notification: BookingNotification,
  reason?: string,
): Promise<EmailStatus> {
  return sendBoth("cancellation", notification, reason);
}

export async function sendRescheduleEmails(
  notification: BookingNotification,
): Promise<EmailStatus> {
  return sendBoth("reschedule", notification);
}

/** Reminder to the invitee only, rendered in their timezone. Returns success. */
export async function sendReminderEmail(
  notification: BookingNotification,
): Promise<boolean> {
  const data = emailData(notification);
  const email = reminderEmail(data, notification.invitee.timezone);
  return sendMail({ to: notification.invitee.email, ...email });
}
