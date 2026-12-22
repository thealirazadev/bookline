import { DateTime } from "luxon";
import { prisma } from "@/lib/db";
import type { EventTypeConfig, SlotQuery } from "@/lib/slots/types";

export interface WeeklyRuleRecord {
  id: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
}

export async function getWeeklyRules(
  hostId: string,
): Promise<WeeklyRuleRecord[]> {
  return prisma.availabilityRule.findMany({
    where: { hostId },
    orderBy: [{ weekday: "asc" }, { startMinute: "asc" }],
    select: { id: true, weekday: true, startMinute: true, endMinute: true },
  });
}

export interface OverrideRecord {
  id: string;
  date: string;
  startMinute: number;
  endMinute: number;
}

export async function getOverrides(hostId: string): Promise<OverrideRecord[]> {
  return prisma.dateOverride.findMany({
    where: { hostId },
    orderBy: [{ date: "asc" }, { startMinute: "asc" }],
    select: { id: true, date: true, startMinute: true, endMinute: true },
  });
}

export interface BlackoutRecord {
  id: string;
  date: string;
}

export async function getBlackouts(hostId: string): Promise<BlackoutRecord[]> {
  return prisma.blackoutDate.findMany({
    where: { hostId },
    orderBy: { date: "asc" },
    select: { id: true, date: true },
  });
}

export interface IntakeQuestionPublic {
  id: string;
  label: string;
  type: string;
  required: boolean;
  order: number;
  options: string[];
}

export interface BookableEventType {
  id: string;
  hostId: string;
  slug: string;
  name: string;
  description: string;
  config: EventTypeConfig;
  hostTimezone: string;
  hostName: string;
  hostEmail: string;
  questions: IntakeQuestionPublic[];
}

/** Load an active (publicly bookable) event type with its host details. */
export async function getActiveEventType(
  slug: string,
): Promise<BookableEventType | null> {
  const eventType = await prisma.eventType.findFirst({
    where: { slug, active: true },
    include: {
      host: { select: { id: true, timezone: true, name: true, email: true } },
      questions: {
        orderBy: { order: "asc" },
        select: {
          id: true,
          label: true,
          type: true,
          required: true,
          order: true,
          options: true,
        },
      },
    },
  });
  if (!eventType) return null;
  return {
    id: eventType.id,
    hostId: eventType.hostId,
    slug: eventType.slug,
    name: eventType.name,
    description: eventType.description,
    hostTimezone: eventType.host.timezone,
    hostName: eventType.host.name,
    hostEmail: eventType.host.email,
    questions: eventType.questions,
    config: {
      durationMin: eventType.durationMin,
      bufferBeforeMin: eventType.bufferBeforeMin,
      bufferAfterMin: eventType.bufferAfterMin,
      minNoticeMin: eventType.minNoticeMin,
      maxDaysAhead: eventType.maxDaysAhead,
    },
  };
}

/**
 * Assemble a pure SlotQuery from stored availability rules, overrides,
 * blackouts, and the confirmed bookings that could block slots in range.
 * `excludeBookingId` drops a booking's own block so a reschedule can reuse its
 * current time.
 */
export async function buildSlotQuery(
  eventType: BookableEventType,
  now: Date,
  excludeBookingId?: string,
): Promise<SlotQuery> {
  const today = DateTime.fromJSDate(now)
    .setZone(eventType.hostTimezone)
    .startOf("day");
  const scanStartDay = today.minus({ days: 2 });
  const scanEndDay = today.plus({ days: eventType.config.maxDaysAhead + 2 });
  const scanStart = scanStartDay.toJSDate();
  const scanEnd = scanEndDay.toJSDate();
  // Overrides and blackouts are keyed by host-local YYYY-MM-DD strings, which
  // sort like dates. Only the days the engine can turn into a bookable slot
  // matter (the day before today for midnight-crossing windows, up to the
  // horizon), so past and far-future rows are not loaded on every request.
  const dateRange = {
    gte: scanStartDay.toISODate() ?? "",
    lte: scanEndDay.toISODate() ?? "",
  };

  const [rules, overrides, blackouts, bookings] = await Promise.all([
    prisma.availabilityRule.findMany({ where: { hostId: eventType.hostId } }),
    prisma.dateOverride.findMany({
      where: { hostId: eventType.hostId, date: dateRange },
    }),
    prisma.blackoutDate.findMany({
      where: { hostId: eventType.hostId, date: dateRange },
    }),
    prisma.booking.findMany({
      where: {
        hostId: eventType.hostId,
        status: "confirmed",
        blockEndUtc: { gt: scanStart },
        blockStartUtc: { lt: scanEnd },
        ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      },
      select: { blockStartUtc: true, blockEndUtc: true },
    }),
  ]);

  return {
    eventType: eventType.config,
    hostTimezone: eventType.hostTimezone,
    rules: rules.map((r) => ({
      weekday: r.weekday,
      startMinute: r.startMinute,
      endMinute: r.endMinute,
    })),
    overrides: overrides.map((o) => ({
      date: o.date,
      startMinute: o.startMinute,
      endMinute: o.endMinute,
    })),
    blackouts: blackouts.map((b) => ({ date: b.date })),
    blocks: bookings.map((b) => ({
      startUtc: b.blockStartUtc,
      endUtc: b.blockEndUtc,
    })),
    now,
  };
}
