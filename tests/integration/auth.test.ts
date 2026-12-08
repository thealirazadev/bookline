import bcrypt from "bcryptjs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cancelBooking } from "@/lib/bookings/cancel";
import { prisma } from "@/lib/db";
import { verifyHostCredentials } from "@/lib/host-credentials";
import { DEFAULT_LOGIN_THROTTLE, loginThrottle } from "@/lib/login-throttle";

const EMAIL = "itest-auth-host@example.com";
const PASSWORD = "correct-horse-battery";
let hostId: string;
let eventTypeId: string;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: EMAIL },
    update: { passwordHash: await bcrypt.hash(PASSWORD, 10) },
    create: {
      email: EMAIL,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      name: "Auth Host",
      timezone: "UTC",
      feedToken: `itest-auth-${Date.now()}`,
    },
  });
  hostId = host.id;

  const eventType = await prisma.eventType.upsert({
    where: { slug: "itest-auth" },
    update: {},
    create: {
      hostId,
      name: "Auth Intro",
      slug: "itest-auth",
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

afterAll(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  await prisma.$disconnect();
});

describe("host credential verification", () => {
  beforeEach(() => {
    loginThrottle.clear();
    vi.restoreAllMocks();
  });

  it("returns the host for correct credentials", async () => {
    const result = await verifyHostCredentials(EMAIL, PASSWORD);
    expect(result).toMatchObject({ id: hostId, email: EMAIL });
  });

  it("rejects a wrong password", async () => {
    expect(await verifyHostCredentials(EMAIL, "wrong")).toBeNull();
  });

  it("rejects an unknown email", async () => {
    expect(
      await verifyHostCredentials("nobody@example.com", PASSWORD),
    ).toBeNull();
  });

  it("ignores case and surrounding spaces in the submitted email", async () => {
    const result = await verifyHostCredentials(
      "  ITEST-Auth-Host@Example.COM ",
      PASSWORD,
    );
    expect(result).toMatchObject({ id: hostId, email: EMAIL });
  });

  it("finds a host whose stored email still has capitals", async () => {
    const legacy = await prisma.host.create({
      data: {
        email: "Itest-Legacy-Host@Example.com",
        passwordHash: await bcrypt.hash(PASSWORD, 10),
        name: "Legacy Host",
        timezone: "UTC",
        feedToken: `itest-legacy-${Date.now()}`,
      },
    });
    try {
      expect(
        await verifyHostCredentials("itest-legacy-host@example.com", PASSWORD),
      ).toMatchObject({ id: legacy.id });
    } finally {
      await prisma.host.delete({ where: { id: legacy.id } });
    }
  });

  it("needs the exact email when two hosts differ only by case", async () => {
    const hash = await bcrypt.hash(PASSWORD, 10);
    const [upper, lower] = await Promise.all([
      prisma.host.create({
        data: {
          email: "Itest-Twin-Host@example.com",
          passwordHash: hash,
          name: "Twin Upper",
          timezone: "UTC",
          feedToken: `itest-twin-upper-${Date.now()}`,
        },
      }),
      prisma.host.create({
        data: {
          email: "itest-twin-host@EXAMPLE.com",
          passwordHash: hash,
          name: "Twin Lower",
          timezone: "UTC",
          feedToken: `itest-twin-lower-${Date.now()}`,
        },
      }),
    ]);
    try {
      expect(
        await verifyHostCredentials("ITEST-TWIN-HOST@example.com", PASSWORD),
      ).toBeNull();
      expect(
        await verifyHostCredentials("Itest-Twin-Host@example.com", PASSWORD),
      ).toMatchObject({ id: upper.id });
      expect(
        await verifyHostCredentials("itest-twin-host@EXAMPLE.com", PASSWORD),
      ).toMatchObject({ id: lower.id });
    } finally {
      await prisma.host.deleteMany({
        where: { id: { in: [upper.id, lower.id] } },
      });
    }
  });

  it("still runs a bcrypt comparison for an unknown email", async () => {
    // Skipping the hash for unknown emails makes them answer measurably
    // faster than a wrong password, which leaks whether an email exists.
    const compare = vi.spyOn(bcrypt, "compare");
    await verifyHostCredentials("nobody@example.com", PASSWORD);
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it("refuses even the right password after too many failures", async () => {
    const now = Date.now();
    for (let i = 0; i < DEFAULT_LOGIN_THROTTLE.maxFailures; i += 1) {
      expect(await verifyHostCredentials(EMAIL, "wrong", now)).toBeNull();
    }

    const compare = vi.spyOn(bcrypt, "compare");
    expect(await verifyHostCredentials(EMAIL, PASSWORD, now)).toBeNull();
    // A throttled attempt does no hashing work at all.
    expect(compare).not.toHaveBeenCalled();

    // Case changes in the submitted email do not reset the count.
    expect(
      await verifyHostCredentials(EMAIL.toUpperCase(), PASSWORD, now),
    ).toBeNull();
  });

  it("lets the host in again once the window has passed", async () => {
    const now = Date.now();
    for (let i = 0; i < DEFAULT_LOGIN_THROTTLE.maxFailures; i += 1) {
      await verifyHostCredentials(EMAIL, "wrong", now);
    }
    const later = now + DEFAULT_LOGIN_THROTTLE.windowMs;
    expect(await verifyHostCredentials(EMAIL, PASSWORD, later)).toMatchObject({
      id: hostId,
    });
  });

  it("clears earlier failures after a successful sign-in", async () => {
    const now = Date.now();
    for (let i = 0; i < DEFAULT_LOGIN_THROTTLE.maxFailures - 1; i += 1) {
      await verifyHostCredentials(EMAIL, "wrong", now);
    }
    expect(await verifyHostCredentials(EMAIL, PASSWORD, now)).not.toBeNull();
    // A fresh budget: one more failure does not lock the account.
    await verifyHostCredentials(EMAIL, "wrong", now);
    expect(await verifyHostCredentials(EMAIL, PASSWORD, now)).not.toBeNull();
  });
});

describe("host-initiated cancellation", () => {
  it("cancels a booking and records the host as the canceller", async () => {
    const now = new Date();
    const start = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    const end = new Date(start.getTime() + 30 * 60_000);
    const booking = await prisma.booking.create({
      data: {
        hostId,
        eventTypeId,
        inviteeName: "Auth Invitee",
        inviteeEmail: "auth-invitee@example.com",
        inviteeTimezone: "UTC",
        startUtc: start,
        endUtc: end,
        blockStartUtc: start,
        blockEndUtc: end,
        status: "confirmed",
        icsUid: `${crypto.randomUUID()}@bookline`,
      },
    });

    const result = await cancelBooking(
      booking.id,
      { cancelledBy: "host", reason: "Slot closed" },
      now,
    );
    expect(result.booking.status).toBe("cancelled");

    const row = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });
    expect(row.status).toBe("cancelled");
    expect(row.cancelledBy).toBe("host");
    expect(row.cancelReason).toBe("Slot closed");
  });
});
