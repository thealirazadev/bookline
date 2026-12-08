import { DateTime } from "luxon";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as manageAvailability } from "@/app/api/manage/[token]/availability/route";
import { GET as manageSlots } from "@/app/api/manage/[token]/slots/route";
import { GET as publicAvailability } from "@/app/api/availability/route";
import { GET as publicSlots } from "@/app/api/slots/route";
import { rescheduleBooking } from "@/lib/bookings/reschedule";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { signManageToken } from "@/lib/tokens";

vi.mock("@/lib/email/mailer", () => ({ sendMail: vi.fn(async () => true) }));

// The reschedule picker has to offer every time the reschedule itself accepts.
// The public slot endpoints count the booking's own block (buffers included)
// as busy, which hides the times right next to the current one.

const SLUG = "itest-manage-slots";
const HOST_EMAIL = "itest-manage-slots-host@example.com";
let hostId: string;
let eventTypeId: string;

// Three days out, so minimum notice and "now" never interfere.
const DATE = DateTime.utc().plus({ days: 3 }).toISODate() ?? "";
const MONTH = DATE.slice(0, 7);
const at = (time: string) => `${DATE}T${time}:00Z`;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: {},
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Manage Slots Host",
      timezone: "UTC",
      feedToken: `itest-manage-slots-${Date.now()}`,
    },
  });
  hostId = host.id;

  const eventType = await prisma.eventType.upsert({
    where: { slug: SLUG },
    update: {},
    create: {
      hostId,
      name: "Buffered Call",
      slug: SLUG,
      durationMin: 30,
      bufferBeforeMin: 15,
      bufferAfterMin: 15,
      minNoticeMin: 0,
      maxDaysAhead: 365,
      reminderLeadMin: 0,
    },
  });
  eventTypeId = eventType.id;

  await prisma.availabilityRule.deleteMany({ where: { hostId } });
  await prisma.availabilityRule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      hostId,
      weekday,
      startMinute: 9 * 60,
      endMinute: 17 * 60,
    })),
  });
});

beforeEach(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  await prisma.dateOverride.deleteMany({ where: { hostId } });
  await prisma.eventType.update({
    where: { id: eventTypeId },
    data: { active: true },
  });
});

afterAll(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  await prisma.dateOverride.deleteMany({ where: { hostId } });
  await prisma.$disconnect();
});

async function bookAt(startIso: string): Promise<string> {
  const start = new Date(startIso);
  const end = new Date(start.getTime() + 30 * 60_000);
  const booking = await prisma.booking.create({
    data: {
      hostId,
      eventTypeId,
      inviteeName: "Slots Tester",
      inviteeEmail: "slots@example.com",
      inviteeTimezone: "UTC",
      startUtc: start,
      endUtc: end,
      blockStartUtc: new Date(start.getTime() - 15 * 60_000),
      blockEndUtc: new Date(end.getTime() + 15 * 60_000),
      status: "confirmed",
      icsUid: `${crypto.randomUUID()}@bookline`,
    },
  });
  return booking.id;
}

function tokenFor(bookingId: string): string {
  return signManageToken(bookingId, env.LINK_TOKEN_SECRET);
}

function getSlots(token: string, query: string): Promise<Response> {
  return manageSlots(
    new Request(`http://localhost/api/manage/${token}/slots?${query}`),
    { params: Promise.resolve({ token }) },
  );
}

function getDays(token: string, query: string): Promise<Response> {
  return manageAvailability(
    new Request(`http://localhost/api/manage/${token}/availability?${query}`),
    { params: Promise.resolve({ token }) },
  );
}

async function slotStarts(response: Response): Promise<string[]> {
  const body = (await response.json()) as { slots: { startUtc: string }[] };
  return body.slots.map((slot) => slot.startUtc);
}

describe("GET /api/manage/[token]/slots", () => {
  it("offers the times next to the booking that a reschedule accepts", async () => {
    const id = await bookAt(at("10:00"));

    // The public list hides both neighbours behind the booking's own buffers.
    const pub = await publicSlots(
      new Request(
        `http://localhost/api/slots?eventType=${SLUG}&date=${DATE}&tz=UTC`,
      ),
    );
    const publicStarts = await slotStarts(pub);
    expect(publicStarts).not.toContain(at("09:30"));
    expect(publicStarts).not.toContain(at("10:30"));

    const res = await getSlots(tokenFor(id), `date=${DATE}&tz=UTC`);
    expect(res.status).toBe(200);
    const starts = await slotStarts(res);
    expect(starts).toContain(at("09:30"));
    expect(starts).toContain(at("10:00"));
    expect(starts).toContain(at("10:30"));

    // And the server does take the move the picker now offers.
    await expect(
      rescheduleBooking(id, { startUtc: at("10:30"), timezone: "UTC" }),
    ).resolves.toMatchObject({ booking: { startUtc: at("10:30") } });
  });

  it("still hides times held by other bookings", async () => {
    const id = await bookAt(at("10:00"));
    await bookAt(at("14:00"));

    const starts = await slotStarts(
      await getSlots(tokenFor(id), `date=${DATE}&tz=UTC`),
    );
    expect(starts).not.toContain(at("13:30"));
    expect(starts).not.toContain(at("14:00"));
    expect(starts).not.toContain(at("14:30"));
  });

  it("keeps working after the event type is deactivated", async () => {
    // Rescheduling an existing booking does not depend on the event type
    // still taking new bookings, so neither does its picker.
    const id = await bookAt(at("10:00"));
    await prisma.eventType.update({
      where: { id: eventTypeId },
      data: { active: false },
    });

    const res = await getSlots(tokenFor(id), `date=${DATE}&tz=UTC`);
    expect(res.status).toBe(200);
    expect(await slotStarts(res)).toContain(at("10:30"));
  });

  it("answers 410 once the booking is cancelled", async () => {
    const id = await bookAt(at("10:00"));
    await prisma.booking.update({
      where: { id },
      data: { status: "cancelled" },
    });

    const res = await getSlots(tokenFor(id), `date=${DATE}&tz=UTC`);
    expect(res.status).toBe(410);
  });

  it("answers 404 for a token that does not verify", async () => {
    const id = await bookAt(at("10:00"));
    const res = await getSlots(`${tokenFor(id)}x`, `date=${DATE}&tz=UTC`);
    expect(res.status).toBe(404);
  });

  it("validates the query", async () => {
    const id = await bookAt(at("10:00"));
    const res = await getSlots(tokenFor(id), "date=soon&tz=Nowhere/City");
    expect(res.status).toBe(400);
  });
});

describe("GET /api/manage/[token]/availability", () => {
  it("marks a day open when only the booking's own buffers block it", async () => {
    // On DATE the host is open 10:00-11:00 only, and the booking at 10:00
    // (with buffers) blocks both slots for everyone else.
    await prisma.dateOverride.create({
      data: { hostId, date: DATE, startMinute: 600, endMinute: 660 },
    });
    const id = await bookAt(at("10:00"));

    const pub = await publicAvailability(
      new Request(
        `http://localhost/api/availability?eventType=${SLUG}&month=${MONTH}&tz=UTC`,
      ),
    );
    const publicDays = (await pub.json()) as {
      days: { date: string; hasSlots: boolean }[];
    };
    expect(publicDays.days.find((d) => d.date === DATE)?.hasSlots).toBe(false);

    const res = await getDays(tokenFor(id), `month=${MONTH}&tz=UTC`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      month: string;
      timezone: string;
      days: { date: string; hasSlots: boolean }[];
    };
    expect(body.month).toBe(MONTH);
    expect(body.timezone).toBe("UTC");
    expect(body.days.find((d) => d.date === DATE)?.hasSlots).toBe(true);
  });

  it("answers 410 once the booking has started", async () => {
    const start = DateTime.utc().minus({ minutes: 5 }).toISO() ?? "";
    const id = await bookAt(start);
    const res = await getDays(tokenFor(id), `month=${MONTH}&tz=UTC`);
    expect(res.status).toBe(410);
  });
});
