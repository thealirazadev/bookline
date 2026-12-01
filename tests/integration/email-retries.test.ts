import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { EMAIL_RETRY_BATCH_SIZE, runEmailRetries } from "@/jobs/email-retries";
import { prisma } from "@/lib/db";
import { sendMail, type OutgoingMail } from "@/lib/email/mailer";
import {
  sendCancellationEmails,
  sendConfirmationEmails,
  type BookingNotification,
} from "@/lib/email/notifications";
import { EMAIL_MAX_ATTEMPTS, emailRetryDelayMs } from "@/lib/email/retries";

// The retry queue is the thing under test; the transport is mocked.
vi.mock("@/lib/email/mailer", () => ({
  sendMail: vi.fn(async () => true),
}));

const HOST_EMAIL = "itest-retry-host@example.com";
const INVITEE_EMAIL = "retry-invitee@example.com";
let hostId: string;
let eventTypeId: string;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: {},
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Retry Host",
      timezone: "UTC",
      feedToken: `itest-retry-${Date.now()}`,
    },
  });
  hostId = host.id;
  const eventType = await prisma.eventType.upsert({
    where: { slug: "itest-retry" },
    update: {},
    create: {
      hostId,
      name: "Retry Intro",
      slug: "itest-retry",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      maxDaysAhead: 365,
      reminderLeadMin: 0,
    },
  });
  eventTypeId = eventType.id;
});

beforeEach(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  vi.mocked(sendMail).mockReset();
  vi.mocked(sendMail).mockResolvedValue(true);
});

afterAll(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  await prisma.$disconnect();
});

interface Fixture {
  id: string;
  notification: BookingNotification;
}

/** A confirmed booking `hoursAhead` from now, one hour long per index. */
async function createBooking(now: Date, index = 0): Promise<Fixture> {
  const start = new Date(now.getTime() + (24 + index) * 3_600_000);
  const end = new Date(start.getTime() + 30 * 60_000);
  const booking = await prisma.booking.create({
    data: {
      hostId,
      eventTypeId,
      inviteeName: "Retry Invitee",
      inviteeEmail: INVITEE_EMAIL,
      inviteeTimezone: "UTC",
      startUtc: start,
      endUtc: end,
      blockStartUtc: start,
      blockEndUtc: end,
      status: "confirmed",
      icsUid: `${crypto.randomUUID()}@bookline`,
      answers: {
        create: [{ label: "Topic", value: "Pricing", order: 0 }],
      },
    },
  });
  return {
    id: booking.id,
    notification: {
      icsUid: booking.icsUid,
      icsSequence: booking.icsSequence,
      eventTypeName: "Retry Intro",
      startUtc: booking.startUtc,
      endUtc: booking.endUtc,
      invitee: { name: "Retry Invitee", email: INVITEE_EMAIL, timezone: "UTC" },
      host: { name: "Retry Host", email: HOST_EMAIL, timezone: "UTC" },
      manageUrl: "http://localhost:3000/manage/x",
      answers: [{ label: "Topic", value: "Pricing" }],
    },
  };
}

/** Make the mailer refuse every message to one address. */
function refuse(address: string): void {
  vi.mocked(sendMail).mockImplementation(
    async (mail: OutgoingMail) => mail.to !== address,
  );
}

function sentTo(address: string): OutgoingMail[] {
  return vi
    .mocked(sendMail)
    .mock.calls.map(([mail]) => mail)
    .filter((mail) => mail.to === address);
}

describe("booking email retries", () => {
  it("queues only the refused side and delivers it once the relay recovers", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);
    refuse(HOST_EMAIL);

    await expect(sendConfirmationEmails(notification)).resolves.toBe("pending");

    const rows = await prisma.emailRetry.findMany({ where: { bookingId: id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "confirmation",
      audience: "host",
      icsSequence: 0,
      attempts: 1,
    });

    // Not due yet: nothing is sent inside the first backoff window.
    vi.mocked(sendMail).mockClear();
    vi.mocked(sendMail).mockResolvedValue(true);
    expect(await runEmailRetries(new Date(Date.now() + 30_000))).toBe(0);
    expect(sendMail).not.toHaveBeenCalled();

    const due = new Date(rows[0].nextAttemptAt.getTime() + 1);
    expect(await runEmailRetries(due)).toBe(1);
    const [mail] = sentTo(HOST_EMAIL);
    expect(sentTo(INVITEE_EMAIL)).toHaveLength(0);
    expect(mail.subject).toContain("Retry Intro");
    expect(mail.text).toContain("Topic: Pricing");
    expect(mail.attachments?.[0].contentType).toContain("method=REQUEST");
    await expect(
      prisma.emailRetry.count({ where: { bookingId: id } }),
    ).resolves.toBe(0);
  });

  it("re-sends a cancellation with its reason and a CANCEL invite", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);
    await prisma.booking.update({
      where: { id },
      data: {
        status: "cancelled",
        cancelledAt: now,
        cancelReason: "Conflict came up",
        cancelledBy: "invitee",
        icsSequence: 1,
      },
    });
    refuse(INVITEE_EMAIL);
    await sendCancellationEmails(
      { ...notification, icsSequence: 1 },
      "Conflict came up",
    );

    vi.mocked(sendMail).mockReset();
    vi.mocked(sendMail).mockResolvedValue(true);
    await runEmailRetries(new Date(Date.now() + emailRetryDelayMs(1) + 1));

    const [mail] = sentTo(INVITEE_EMAIL);
    expect(mail.text).toContain("Conflict came up");
    expect(mail.attachments?.[0].contentType).toContain("method=CANCEL");
  });

  it("drops a retry once a later change has superseded it", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);
    refuse(INVITEE_EMAIL);
    await sendConfirmationEmails(notification);

    // A reschedule bumped SEQUENCE and sent its own updated invite.
    await prisma.booking.update({ where: { id }, data: { icsSequence: 1 } });
    vi.mocked(sendMail).mockReset();
    vi.mocked(sendMail).mockResolvedValue(true);

    expect(
      await runEmailRetries(new Date(Date.now() + emailRetryDelayMs(1) + 1)),
    ).toBe(0);
    expect(sendMail).not.toHaveBeenCalled();
    await expect(
      prisma.emailRetry.count({ where: { bookingId: id } }),
    ).resolves.toBe(0);
  });

  it("drops a retry once the booking has started", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);
    refuse(INVITEE_EMAIL);
    await sendConfirmationEmails(notification);
    vi.mocked(sendMail).mockReset();
    vi.mocked(sendMail).mockResolvedValue(true);

    await runEmailRetries(new Date(notification.startUtc.getTime() + 1));

    expect(sendMail).not.toHaveBeenCalled();
    await expect(
      prisma.emailRetry.count({ where: { bookingId: id } }),
    ).resolves.toBe(0);
  });

  it("backs off exponentially and abandons after the attempt cap", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);
    refuse(INVITEE_EMAIL);
    await sendConfirmationEmails(notification);

    let clock = Date.now();
    for (let attempt = 2; attempt <= EMAIL_MAX_ATTEMPTS; attempt += 1) {
      const row = await prisma.emailRetry.findFirst({
        where: { bookingId: id },
      });
      expect(row?.attempts).toBe(attempt - 1);
      // One millisecond early is still too early.
      await runEmailRetries(new Date(row!.nextAttemptAt.getTime() - 1));
      expect(sentTo(INVITEE_EMAIL)).toHaveLength(attempt - 1);

      clock = row!.nextAttemptAt.getTime();
      await runEmailRetries(new Date(clock));
      expect(sentTo(INVITEE_EMAIL)).toHaveLength(attempt);
      const next = await prisma.emailRetry.findFirst({
        where: { bookingId: id },
      });
      if (attempt < EMAIL_MAX_ATTEMPTS) {
        expect(next?.nextAttemptAt.getTime()).toBe(
          clock + emailRetryDelayMs(attempt),
        );
      } else {
        expect(next).toBeNull();
      }
    }
    expect(sentTo(INVITEE_EMAIL)).toHaveLength(EMAIL_MAX_ATTEMPTS);
  });

  it("does not queue anything when both sides are delivered", async () => {
    const now = new Date();
    const { id, notification } = await createBooking(now);

    await expect(sendConfirmationEmails(notification)).resolves.toBe("sent");
    await expect(
      prisma.emailRetry.count({ where: { bookingId: id } }),
    ).resolves.toBe(0);
  });

  it("works through more than one claim batch in a single run", async () => {
    const now = new Date();
    refuse(INVITEE_EMAIL);
    const count = EMAIL_RETRY_BATCH_SIZE + 2;
    for (let i = 0; i < count; i += 1) {
      const { notification } = await createBooking(now, i);
      await sendConfirmationEmails(notification);
    }
    vi.mocked(sendMail).mockReset();
    vi.mocked(sendMail).mockResolvedValue(true);

    expect(
      await runEmailRetries(new Date(Date.now() + emailRetryDelayMs(1) + 1)),
    ).toBe(count);
  });
});

describe("emailRetryDelayMs", () => {
  it("doubles from one minute and caps at an hour", () => {
    const minutes = [1, 2, 3, 4, 5, 6, 7, 8, 40].map(
      (attempts) => emailRetryDelayMs(attempts) / 60_000,
    );
    expect(minutes).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
  });
});
