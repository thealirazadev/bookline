import { DateTime } from "luxon";
import { prisma } from "@/lib/db";
import type { FeedBooking } from "@/lib/ics/feed";

/** Confirmed bookings for a host's iCal feed, from 30 days ago onward. */
export async function loadFeedBookings(
  hostId: string,
  now: Date = new Date(),
): Promise<FeedBooking[]> {
  const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const bookings = await prisma.booking.findMany({
    where: { hostId, status: "confirmed", startUtc: { gte: from } },
    orderBy: { startUtc: "asc" },
    include: { eventType: { select: { name: true } } },
  });
  return bookings.map((booking) => ({
    icsUid: booking.icsUid,
    icsSequence: booking.icsSequence,
    startUtc: booking.startUtc,
    endUtc: booking.endUtc,
    updatedAt: booking.updatedAt,
    eventTypeName: booking.eventType.name,
    inviteeName: booking.inviteeName,
    inviteeEmail: booking.inviteeEmail,
  }));
}

export function toUtcIso(instant: Date): string {
  return DateTime.fromJSDate(instant, { zone: "utc" }).toFormat(
    "yyyy-LL-dd'T'HH:mm:ss'Z'",
  );
}

export interface DashboardBooking {
  id: string;
  eventTypeName: string;
  inviteeName: string;
  inviteeEmail: string;
  startUtc: string;
  endUtc: string;
  status: string;
}

function toDashboardBooking(booking: {
  id: string;
  inviteeName: string;
  inviteeEmail: string;
  startUtc: Date;
  endUtc: Date;
  status: string;
  eventType: { name: string };
}): DashboardBooking {
  return {
    id: booking.id,
    eventTypeName: booking.eventType.name,
    inviteeName: booking.inviteeName,
    inviteeEmail: booking.inviteeEmail,
    startUtc: toUtcIso(booking.startUtc),
    endUtc: toUtcIso(booking.endUtc),
    status: booking.status,
  };
}

/** Past bookings shown per dashboard page. Upcoming bookings are not paged. */
export const DASHBOARD_PAST_PAGE_SIZE = 25;

/** Highest page number accepted from the URL; anything else reads as page 1. */
const MAX_PAGE = 100_000;

/**
 * Read a 1-based page number from a search param. Missing, malformed or
 * out-of-range values fall back to the first page rather than an error.
 */
export function parsePageParam(
  value: string | readonly string[] | undefined,
): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) return 1;
  const page = Number(raw);
  return page <= MAX_PAGE ? page : 1;
}

export interface DashboardBookings {
  upcoming: DashboardBooking[];
  /** One page of past bookings, newest first. */
  past: DashboardBooking[];
  pastPage: number;
  /** Whether an older page of past bookings exists. */
  pastHasMore: boolean;
}

/**
 * Upcoming (future) bookings and one page of past bookings for the dashboard.
 * Past bookings only grow, so they are paged; a host's upcoming list stays
 * bounded by the booking horizon.
 */
export async function listDashboardBookings(
  hostId: string,
  now: Date = new Date(),
  {
    pastPage = 1,
    pageSize = DASHBOARD_PAST_PAGE_SIZE,
  }: { pastPage?: number; pageSize?: number } = {},
): Promise<DashboardBookings> {
  const select = {
    id: true,
    inviteeName: true,
    inviteeEmail: true,
    startUtc: true,
    endUtc: true,
    status: true,
    eventType: { select: { name: true } },
  };

  const [upcoming, past] = await Promise.all([
    prisma.booking.findMany({
      where: { hostId, startUtc: { gte: now } },
      orderBy: { startUtc: "asc" },
      select,
    }),
    // One row beyond the page tells whether an older page exists. The id
    // tie-break keeps rows with the same start in a stable order across pages.
    prisma.booking.findMany({
      where: { hostId, startUtc: { lt: now } },
      orderBy: [{ startUtc: "desc" }, { id: "desc" }],
      skip: (pastPage - 1) * pageSize,
      take: pageSize + 1,
      select,
    }),
  ]);

  return {
    upcoming: upcoming.map(toDashboardBooking),
    past: past.slice(0, pageSize).map(toDashboardBooking),
    pastPage,
    pastHasMore: past.length > pageSize,
  };
}

export interface DashboardBookingDetail {
  id: string;
  eventTypeName: string;
  inviteeName: string;
  inviteeEmail: string;
  inviteeTimezone: string;
  startUtc: string;
  endUtc: string;
  status: string;
  answers: { id: string; label: string; value: string }[];
}

/**
 * One booking owned by the host, with its intake answers in display order, for
 * the dashboard detail page. Returns null when the booking is missing or the
 * host does not own it.
 */
export async function loadDashboardBookingDetail(
  bookingId: string,
  hostId: string,
): Promise<DashboardBookingDetail | null> {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, hostId },
    select: {
      id: true,
      inviteeName: true,
      inviteeEmail: true,
      inviteeTimezone: true,
      startUtc: true,
      endUtc: true,
      status: true,
      eventType: { select: { name: true } },
      answers: {
        orderBy: { order: "asc" },
        select: { id: true, label: true, value: true },
      },
    },
  });
  if (!booking) return null;
  return {
    id: booking.id,
    eventTypeName: booking.eventType.name,
    inviteeName: booking.inviteeName,
    inviteeEmail: booking.inviteeEmail,
    inviteeTimezone: booking.inviteeTimezone,
    startUtc: toUtcIso(booking.startUtc),
    endUtc: toUtcIso(booking.endUtc),
    status: booking.status,
    answers: booking.answers,
  };
}

/** Full booking with the host and event-type context needed to act on it. */
export async function loadBookingContext(bookingId: string) {
  return prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      eventType: {
        select: {
          name: true,
          slug: true,
          durationMin: true,
          bufferBeforeMin: true,
          bufferAfterMin: true,
          minNoticeMin: true,
          maxDaysAhead: true,
        },
      },
      host: {
        select: { id: true, name: true, email: true, timezone: true },
      },
    },
  });
}

export type BookingContext = NonNullable<
  Awaited<ReturnType<typeof loadBookingContext>>
>;

export interface ManageBookingView {
  booking: {
    id: string;
    eventType: { slug: string; name: string; durationMin: number };
    startUtc: string;
    endUtc: string;
    inviteeName: string;
    inviteeTimezone: string;
    status: string;
  };
  actions: { cancellable: boolean; reschedulable: boolean };
}

/** Manage-page view of a booking, with actions derived from status and time. */
export async function getManageBookingView(
  bookingId: string,
  now: Date = new Date(),
): Promise<ManageBookingView | null> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      eventType: { select: { slug: true, name: true, durationMin: true } },
    },
  });
  if (!booking) return null;

  const actionable =
    booking.status === "confirmed" &&
    booking.startUtc.getTime() > now.getTime();

  return {
    booking: {
      id: booking.id,
      eventType: {
        slug: booking.eventType.slug,
        name: booking.eventType.name,
        durationMin: booking.eventType.durationMin,
      },
      startUtc: toUtcIso(booking.startUtc),
      endUtc: toUtcIso(booking.endUtc),
      inviteeName: booking.inviteeName,
      inviteeTimezone: booking.inviteeTimezone,
      status: booking.status,
    },
    actions: { cancellable: actionable, reschedulable: actionable },
  };
}
