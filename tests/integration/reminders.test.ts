import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { prisma } from "@/lib/db";
import { sendMail } from "@/lib/email/mailer";
import {
  REMINDER_BATCH_SIZE,
  REMINDER_LEASE_MS,
  reminderRetryDelayMs,
  runReminders,
} from "@/jobs/reminders";

// The claim is the thing under test; mock the transport and count sends.
vi.mock("@/lib/email/mailer", () => ({
  sendMail: vi.fn(async () => true),
}));

const HOST_EMAIL = "itest-reminder-host@example.com";
let hostId: string;
let eventTypeId: string;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: {},
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Reminder Host",
      timezone: "UTC",
      feedToken: `itest-reminder-${Date.now()}`,
    },
  });
  hostId = host.id;

  const eventType = await prisma.eventType.upsert({
    where: { slug: "itest-reminder" },
    update: { reminderLeadMin: 60 },
    create: {
      hostId,
      name: "Reminder Intro",
      slug: "itest-reminder",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      maxDaysAhead: 365,
      reminderLeadMin: 60,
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

// One-minute bookings laid end to end inside the 60-minute lead, so several
// due reminders can coexist under the no-overlap constraint. They were made a
// day earlier, before the window opened, unless `createdAt` says otherwise.
async function createDueBooking(
  now: Date,
  index = 0,
  createdAt: Date = new Date(now.getTime() - 24 * 60 * 60_000),
): Promise<string> {
  const start = new Date(now.getTime() + (1 + index) * 60_000);
  const end = new Date(start.getTime() + 60_000);
  const booking = await prisma.booking.create({
    data: {
      createdAt,
      hostId,
      eventTypeId,
      inviteeName: "Reminder Invitee",
      inviteeEmail: "reminder-invitee@example.com",
      inviteeTimezone: "UTC",
      startUtc: start,
      endUtc: end,
      blockStartUtc: start,
      blockEndUtc: end,
      status: "confirmed",
      icsUid: `${crypto.randomUUID()}@bookline`,
    },
  });
  return booking.id;
}

// What a reschedule does to a row, without the slot engine: new times and the
// reminder state cleared for the new start.
async function moveBooking(id: string, start: Date): Promise<void> {
  const end = new Date(start.getTime() + 60_000);
  await prisma.booking.update({
    where: { id },
    data: {
      startUtc: start,
      endUtc: end,
      blockStartUtc: start,
      blockEndUtc: end,
      icsSequence: { increment: 1 },
      reminderSentAt: null,
      reminderAttempts: 0,
      reminderNextAttemptAt: null,
    },
  });
}

describe("reminder idempotency", () => {
  it("sends exactly one email when two job runs fire concurrently", async () => {
    const now = new Date();
    const id = await createDueBooking(now);

    await Promise.all([runReminders(now), runReminders(now)]);

    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).not.toBeNull();
  });

  it("does not send again on a later run once claimed", async () => {
    const now = new Date();
    await createDueBooking(now);

    await runReminders(now);
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);

    await runReminders(new Date(now.getTime() + 60_000));
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);
  });

  it("does not resend a reminder a prior process already sent", async () => {
    // reminderSentAt is only written after the mailer accepted the message, so
    // a row that carries it is done, whichever process sent it.
    const now = new Date();
    const id = await createDueBooking(now);
    const sentAt = new Date(now.getTime() - 5_000);
    await prisma.booking.update({
      where: { id },
      data: { reminderSentAt: sentAt },
    });

    const sent = await runReminders(now);

    expect(sent).toBe(0);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt?.toISOString()).toBe(sentAt.toISOString());
  });

  it("recovers a reminder whose sender died after claiming it", async () => {
    // A previous process leased the row and crashed before sending. The lease
    // has run out, so this run must deliver it instead of losing it.
    const now = new Date();
    const id = await createDueBooking(now);
    await prisma.booking.update({
      where: { id },
      data: { reminderNextAttemptAt: new Date(now.getTime() - 1_000) },
    });

    const sent = await runReminders(now);

    expect(sent).toBe(1);
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).not.toBeNull();
    expect(row.reminderNextAttemptAt).toBeNull();
  });

  it("leaves a reminder alone while another run's lease is live", async () => {
    const now = new Date();
    const id = await createDueBooking(now, 20); // starts after the lease ends
    const leaseUntil = new Date(now.getTime() + REMINDER_LEASE_MS);
    await prisma.booking.update({
      where: { id },
      data: { reminderNextAttemptAt: leaseUntil },
    });

    expect(await runReminders(now)).toBe(0);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();

    // Once the lease lapses without a sent mark, the reminder is picked up.
    expect(await runReminders(new Date(leaseUntil.getTime() + 1))).toBe(1);
  });

  it("backs off after a failed send instead of retrying every tick", async () => {
    const now = new Date();
    const id = await createDueBooking(now, 10);
    vi.mocked(sendMail).mockResolvedValue(false);

    expect(await runReminders(now)).toBe(0);
    let row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).toBeNull();
    expect(row.reminderAttempts).toBe(1);
    expect(row.reminderNextAttemptAt?.getTime()).toBe(
      now.getTime() + reminderRetryDelayMs(1),
    );

    // Inside the backoff window nothing is attempted.
    await runReminders(new Date(now.getTime() + 30_000));
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);

    // The second failure doubles the wait.
    const second = new Date(now.getTime() + reminderRetryDelayMs(1));
    await runReminders(second);
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(2);
    row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderAttempts).toBe(2);
    expect(row.reminderNextAttemptAt?.getTime()).toBe(
      second.getTime() + reminderRetryDelayMs(2),
    );

    // When the relay recovers, the retry delivers and clears the retry state.
    vi.mocked(sendMail).mockResolvedValue(true);
    const third = new Date(second.getTime() + reminderRetryDelayMs(2));
    expect(await runReminders(third)).toBe(1);
    row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt?.toISOString()).toBe(third.toISOString());
    expect(row.reminderAttempts).toBe(0);
    expect(row.reminderNextAttemptAt).toBeNull();
  });

  it("stops retrying once the booking has started", async () => {
    const now = new Date();
    const id = await createDueBooking(now); // starts one minute from now
    vi.mocked(sendMail).mockResolvedValue(false);

    await runReminders(now);
    // The first retry falls due exactly at the start: too late to be useful.
    await runReminders(new Date(now.getTime() + reminderRetryDelayMs(1)));

    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).toBeNull();
  });

  it("keeps going when one booking in the batch throws", async () => {
    const now = new Date();
    const first = await createDueBooking(now, 0);
    const second = await createDueBooking(now, 1);
    vi.mocked(sendMail)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(true);

    expect(await runReminders(now)).toBe(1);

    const rows = await prisma.booking.findMany({
      where: { id: { in: [first, second] } },
    });
    expect(rows.filter((row) => row.reminderSentAt !== null)).toHaveLength(1);
    const failed = rows.find((row) => row.reminderSentAt === null);
    expect(failed?.reminderAttempts).toBe(1);
  });

  it("drains a backlog larger than one claim batch in a single run", async () => {
    const now = new Date();
    const count = REMINDER_BATCH_SIZE + 3;
    for (let i = 0; i < count; i += 1) await createDueBooking(now, i);

    expect(await runReminders(now)).toBe(count);
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(count);
  });

  it("does not mark the new time reminded when the booking moved mid-send", async () => {
    // The send went out for the old start; while it was in flight the invitee
    // rescheduled, which cleared the reminder state for the new start. Marking
    // the row sent now would swallow the reminder for the new time.
    const now = new Date();
    const id = await createDueBooking(now, 5);
    const movedStart = new Date(now.getTime() + 40 * 60_000);
    vi.mocked(sendMail).mockImplementationOnce(async () => {
      await moveBooking(id, movedStart);
      return true;
    });

    expect(await runReminders(now)).toBe(1);
    let row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).toBeNull();
    expect(row.reminderNextAttemptAt).toBeNull();

    // The next tick reminds the invitee about the new time.
    expect(await runReminders(new Date(now.getTime() + 60_000))).toBe(1);
    expect(vi.mocked(sendMail)).toHaveBeenCalledTimes(2);
    row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).not.toBeNull();
  });

  it("does not back off the new time when a send for the old time fails", async () => {
    const now = new Date();
    const id = await createDueBooking(now, 5);
    const movedStart = new Date(now.getTime() + 40 * 60_000);
    vi.mocked(sendMail).mockImplementationOnce(async () => {
      await moveBooking(id, movedStart);
      return false;
    });

    expect(await runReminders(now)).toBe(0);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderAttempts).toBe(0);
    expect(row.reminderNextAttemptAt).toBeNull();
  });

  it("skips a booking made inside its reminder window", async () => {
    // Booked 30 minutes before a start that is 60 minutes out: the
    // confirmation just went out, so a reminder would arrive right after it.
    const now = new Date();
    const id = await createDueBooking(
      now,
      0,
      new Date(now.getTime() - 30 * 60_000),
    );

    expect(await runReminders(now)).toBe(0);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).toBeNull();
  });

  it("reminds a booking made just before its reminder window opened", async () => {
    const now = new Date();
    const start = new Date(now.getTime() + 60_000);
    // The window for this start opened 59 minutes ago (60-minute lead).
    const id = await createDueBooking(
      now,
      0,
      new Date(start.getTime() - 60 * 60_000 - 1),
    );

    expect(await runReminders(now)).toBe(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.reminderSentAt).not.toBeNull();
  });

  it("never reminds a cancelled booking", async () => {
    const now = new Date();
    const id = await createDueBooking(now);
    await prisma.booking.update({
      where: { id },
      data: { status: "cancelled", cancelledAt: now },
    });

    const sent = await runReminders(now);
    expect(sent).toBe(0);
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
  });
});

describe("reminderRetryDelayMs", () => {
  it("doubles from one minute and caps at thirty", () => {
    const minutes = [1, 2, 3, 4, 5, 6, 7, 50].map(
      (failures) => reminderRetryDelayMs(failures) / 60_000,
    );
    expect(minutes).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  });
});
