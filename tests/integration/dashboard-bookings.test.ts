import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  DASHBOARD_PAST_PAGE_SIZE,
  listDashboardBookings,
  parsePageParam,
} from "@/lib/queries/bookings";

const HOST_EMAIL = "itest-dashboard-host@example.com";
const NOW = new Date("2026-06-15T12:00:00Z");
const HOUR = 60 * 60_000;
const PAST_COUNT = DASHBOARD_PAST_PAGE_SIZE * 2 + 3;
let hostId: string;

beforeAll(async () => {
  await prisma.host.deleteMany({ where: { email: HOST_EMAIL } });
  const host = await prisma.host.create({
    data: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Dashboard Host",
      timezone: "UTC",
      feedToken: `itest-dashboard-${Date.now()}`,
    },
  });
  hostId = host.id;
  const eventType = await prisma.eventType.create({
    data: {
      hostId,
      name: "Dashboard Intro",
      slug: "itest-dashboard",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      maxDaysAhead: 365,
      reminderLeadMin: 0,
    },
  });

  // Past bookings one hour apart, newest first by index, plus two upcoming.
  const starts = [
    ...Array.from(
      { length: PAST_COUNT },
      (_, i) => new Date(NOW.getTime() - (i + 1) * HOUR),
    ),
    new Date(NOW.getTime() + HOUR),
    new Date(NOW.getTime() + 2 * HOUR),
  ];
  await prisma.booking.createMany({
    data: starts.map((start, i) => {
      const end = new Date(start.getTime() + 30 * 60_000);
      return {
        hostId,
        eventTypeId: eventType.id,
        inviteeName: `Invitee ${i}`,
        inviteeEmail: `invitee-${i}@example.com`,
        inviteeTimezone: "UTC",
        startUtc: start,
        endUtc: end,
        blockStartUtc: start,
        blockEndUtc: end,
        status: "confirmed",
        icsUid: `${crypto.randomUUID()}@bookline`,
      };
    }),
  });
});

afterAll(async () => {
  await prisma.booking.deleteMany({ where: { hostId } });
  await prisma.eventType.deleteMany({ where: { slug: "itest-dashboard" } });
  await prisma.host.deleteMany({ where: { email: HOST_EMAIL } });
  await prisma.$disconnect();
});

describe("dashboard past bookings paging", () => {
  it("loads one page of past bookings, newest first, and says more exist", async () => {
    const result = await listDashboardBookings(hostId, NOW);

    expect(result.upcoming).toHaveLength(2);
    expect(result.past).toHaveLength(DASHBOARD_PAST_PAGE_SIZE);
    expect(result.past[0].inviteeName).toBe("Invitee 0");
    expect(result.pastPage).toBe(1);
    expect(result.pastHasMore).toBe(true);
  });

  it("continues where the previous page stopped", async () => {
    const page2 = await listDashboardBookings(hostId, NOW, { pastPage: 2 });
    expect(page2.past[0].inviteeName).toBe(
      `Invitee ${DASHBOARD_PAST_PAGE_SIZE}`,
    );
    expect(page2.pastHasMore).toBe(true);

    const page3 = await listDashboardBookings(hostId, NOW, { pastPage: 3 });
    expect(page3.past).toHaveLength(3);
    expect(page3.pastHasMore).toBe(false);
    // Upcoming bookings are not paged.
    expect(page3.upcoming).toHaveLength(2);
  });

  it("returns an empty page past the end", async () => {
    const result = await listDashboardBookings(hostId, NOW, { pastPage: 9 });
    expect(result.past).toEqual([]);
    expect(result.pastHasMore).toBe(false);
  });
});

describe("parsePageParam", () => {
  it.each([
    [undefined, 1],
    ["", 1],
    ["0", 1],
    ["-2", 1],
    ["1.5", 1],
    ["abc", 1],
    ["3", 3],
    [["4", "5"], 4],
    ["99999999999", 1],
  ] as const)("reads %j as page %i", (value, expected) => {
    expect(parsePageParam(value)).toBe(expected);
  });
});
