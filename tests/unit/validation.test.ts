import { describe, expect, it } from "vitest";
import {
  findWeeklyOverlap,
  findWindowOverlap,
  weeklyRulesSchema,
} from "@/lib/validation/availability";
import { createBookingSchema } from "@/lib/validation/booking";
import {
  dateSchema,
  monthSchema,
  timezoneSchema,
} from "@/lib/validation/common";
import {
  EVENT_TYPE_LIMITS,
  eventTypeCreateSchema,
  eventTypePatchSchema,
} from "@/lib/validation/eventType";

describe("weekly rule overlap detection", () => {
  it("flags two overlapping windows on the same weekday", () => {
    expect(
      findWeeklyOverlap([
        { weekday: 0, startMinute: 540, endMinute: 660 },
        { weekday: 0, startMinute: 600, endMinute: 720 },
      ]),
    ).toBe(0);
  });

  it("allows adjacent (touching) windows on the same weekday", () => {
    expect(
      findWeeklyOverlap([
        { weekday: 0, startMinute: 540, endMinute: 660 },
        { weekday: 0, startMinute: 660, endMinute: 720 },
      ]),
    ).toBeNull();
  });

  it("flags a midnight-crossing window overlapping a late window", () => {
    // Friday 22:00-02:00 crosses midnight; 23:00-23:30 sits inside it.
    expect(
      findWeeklyOverlap([
        { weekday: 4, startMinute: 1320, endMinute: 120 },
        { weekday: 4, startMinute: 1380, endMinute: 1410 },
      ]),
    ).toBe(4);
  });

  it("does not flag a crossing window against an unrelated early window", () => {
    // Friday 22:00-02:00 vs Friday 01:00-02:00 (early Friday) do not conflict.
    expect(
      findWeeklyOverlap([
        { weekday: 4, startMinute: 1320, endMinute: 120 },
        { weekday: 4, startMinute: 60, endMinute: 120 },
      ]),
    ).toBeNull();
  });

  it("does not flag overlaps across different weekdays", () => {
    expect(
      findWeeklyOverlap([
        { weekday: 0, startMinute: 540, endMinute: 720 },
        { weekday: 1, startMinute: 540, endMinute: 720 },
      ]),
    ).toBeNull();
  });

  it("detects overlap within a single date's windows", () => {
    expect(
      findWindowOverlap([
        { startMinute: 540, endMinute: 660 },
        { startMinute: 600, endMinute: 720 },
      ]),
    ).toBe(true);
    expect(
      findWindowOverlap([
        { startMinute: 540, endMinute: 600 },
        { startMinute: 600, endMinute: 660 },
      ]),
    ).toBe(false);
  });

  it("parses a valid weekly rule set", () => {
    const result = weeklyRulesSchema.safeParse({
      rules: [{ weekday: 4, startMinute: 1320, endMinute: 120 }],
    });
    expect(result.success).toBe(true);
  });
});

describe("event type bounds", () => {
  const base = {
    name: "Intro",
    slug: "intro",
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    minNoticeMin: 0,
    maxDaysAhead: 30,
    reminderLeadMin: 0,
  };

  it("accepts a valid event type", () => {
    expect(eventTypeCreateSchema.safeParse(base).success).toBe(true);
  });

  it("rejects a non-positive duration", () => {
    const result = eventTypeCreateSchema.safeParse({ ...base, durationMin: 0 });
    expect(result.success).toBe(false);
  });

  it("rejects a negative buffer", () => {
    const result = eventTypeCreateSchema.safeParse({
      ...base,
      bufferBeforeMin: -1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a horizon below one day", () => {
    const result = eventTypeCreateSchema.safeParse({
      ...base,
      maxDaysAhead: 0,
    });
    expect(result.success).toBe(false);
  });

  it.each([
    ["durationMin", 24 * 60],
    ["bufferBeforeMin", 24 * 60],
    ["bufferAfterMin", 24 * 60],
    ["minNoticeMin", 365 * 24 * 60],
    ["maxDaysAhead", 730],
    ["reminderLeadMin", 7 * 24 * 60],
  ] as const)("caps %s at %i", (field, max) => {
    expect(EVENT_TYPE_LIMITS[field]).toBe(max);
    expect(
      eventTypeCreateSchema.safeParse({ ...base, [field]: max }).success,
    ).toBe(true);
    const over = eventTypeCreateSchema.safeParse({ ...base, [field]: max + 1 });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.path).toEqual([field]);
    expect(eventTypePatchSchema.safeParse({ [field]: max + 1 }).success).toBe(
      false,
    );
  });

  it("rejects a duplicate-invalid slug shape", () => {
    const result = eventTypeCreateSchema.safeParse({
      ...base,
      slug: "Not A Slug",
    });
    expect(result.success).toBe(false);
  });
});

describe("event type patch", () => {
  it("leaves out every field the request did not send", () => {
    // A create fills description and active with defaults; a partial update
    // must not, or renaming an event type would wipe its description and
    // reactivate it.
    const result = eventTypePatchSchema.parse({ slug: "renamed" });
    expect(result).toEqual({ slug: "renamed" });
  });

  it("still validates the fields it does send", () => {
    expect(eventTypePatchSchema.safeParse({ durationMin: 0 }).success).toBe(
      false,
    );
    expect(eventTypePatchSchema.parse({ active: false })).toEqual({
      active: false,
    });
  });

  it("keeps the create defaults", () => {
    const result = eventTypeCreateSchema.parse({
      name: "Intro",
      slug: "intro",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      maxDaysAhead: 30,
      reminderLeadMin: 0,
    });
    expect(result.description).toBe("");
    expect(result.active).toBe(true);
  });
});

describe("input guards", () => {
  it("rejects an invalid IANA timezone", () => {
    expect(timezoneSchema.safeParse("Mars/Olympus").success).toBe(false);
    expect(timezoneSchema.safeParse("America/New_York").success).toBe(true);
  });

  it("rejects calendar dates that do not exist", () => {
    // These pass a digits-only pattern; stored as an override or blackout
    // they could never match a real day, and /api/slots answered 200 empty.
    for (const bad of [
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "2026-04-31",
    ]) {
      expect(dateSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(dateSchema.safeParse("2028-02-29").success).toBe(true);
    expect(dateSchema.safeParse("2026-12-31").success).toBe(true);
  });

  it("rejects months that do not exist", () => {
    expect(monthSchema.safeParse("2026-13").success).toBe(false);
    expect(monthSchema.safeParse("2026-00").success).toBe(false);
    expect(monthSchema.safeParse("2026-12").success).toBe(true);
  });

  it("rejects an invalid booking email", () => {
    const result = createBookingSchema.safeParse({
      eventType: "intro-call",
      startUtc: "2026-08-03T16:00:00Z",
      name: "Dana",
      email: "not-an-email",
      timezone: "UTC",
    });
    expect(result.success).toBe(false);
  });
});
