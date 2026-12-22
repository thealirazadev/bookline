import { DateTime } from "luxon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { buildSlotQuery, getActiveEventType } from "@/lib/queries/availability";
import { slotsForDay } from "@/lib/slots/engine";

// buildSlotQuery loads a host's date overrides and blackouts on every public
// availability request. Rows for days the engine can never offer (long past,
// or past the booking horizon) must stay in the database, not in the query.

const SLUG = "itest-slot-query-range";
const HOST_EMAIL = "itest-slot-query-range-host@example.com";
const NOW = new Date("2027-03-10T12:00:00Z");
const day = (offset: number) =>
  DateTime.fromJSDate(NOW, { zone: "utc" })
    .plus({ days: offset })
    .toISODate() ?? "";

let hostId: string;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: {},
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Range Host",
      timezone: "UTC",
      feedToken: `itest-slot-query-range-${Date.now()}`,
    },
  });
  hostId = host.id;
  await prisma.eventType.upsert({
    where: { slug: SLUG },
    update: { maxDaysAhead: 10, minNoticeMin: 0, active: true },
    create: {
      hostId,
      name: "Range Call",
      slug: SLUG,
      durationMin: 60,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      maxDaysAhead: 10,
      reminderLeadMin: 0,
    },
  });

  await prisma.dateOverride.deleteMany({ where: { hostId } });
  await prisma.blackoutDate.deleteMany({ where: { hostId } });
  await prisma.dateOverride.createMany({
    data: [
      // A year ago and well past the 10-day horizon: never bookable.
      { hostId, date: day(-365), startMinute: 540, endMinute: 600 },
      { hostId, date: day(40), startMinute: 540, endMinute: 600 },
      // Yesterday, crossing midnight into today: its tail is bookable.
      { hostId, date: day(-1), startMinute: 23 * 60 + 59, endMinute: 15 * 60 },
      { hostId, date: day(3), startMinute: 540, endMinute: 600 },
      { hostId, date: day(12), startMinute: 540, endMinute: 600 },
    ],
  });
  await prisma.blackoutDate.createMany({
    data: [
      { hostId, date: day(-200) },
      { hostId, date: day(5) },
      { hostId, date: day(300) },
    ],
  });
});

afterAll(async () => {
  await prisma.dateOverride.deleteMany({ where: { hostId } });
  await prisma.blackoutDate.deleteMany({ where: { hostId } });
  await prisma.$disconnect();
});

describe("buildSlotQuery date range", () => {
  it("loads only overrides and blackouts the engine can use", async () => {
    const eventType = await getActiveEventType(SLUG);
    if (!eventType) throw new Error("event type missing");
    const query = await buildSlotQuery(eventType, NOW);

    expect([...new Set(query.overrides.map((o) => o.date))].sort()).toEqual(
      [day(-1), day(3), day(12)].sort(),
    );
    expect(query.blackouts.map((b) => b.date)).toEqual([day(5)]);
  });

  it("still offers today's part of a window that starts yesterday", async () => {
    const eventType = await getActiveEventType(SLUG);
    if (!eventType) throw new Error("event type missing");
    const query = await buildSlotQuery(eventType, NOW);

    const starts = slotsForDay(query, "UTC", day(0)).map((s) => s.startUtc);
    expect(starts).toContain(`${day(0)}T12:59:00Z`);
  });
});
