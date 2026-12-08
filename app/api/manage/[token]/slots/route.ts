import { NextResponse } from "next/server";
import { rescheduleSlotQuery } from "@/lib/bookings/reschedule";
import { env } from "@/lib/env";
import { handleRouteError, tokenInvalid, validationError } from "@/lib/errors";
import { slotsForDay } from "@/lib/slots/engine";
import { verifyManageToken } from "@/lib/tokens";
import { manageSlotsQuerySchema } from "@/lib/validation/booking";
import { zodToFields } from "@/lib/validation/common";

/**
 * Open times on one day for rescheduling this booking. Unlike /api/slots, the
 * booking's own block does not count as busy, so the list matches what
 * POST /api/manage/[token]/reschedule accepts.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  try {
    const { token } = await params;
    const bookingId = verifyManageToken(token, env.LINK_TOKEN_SECRET);
    if (!bookingId) throw tokenInvalid();

    const { searchParams } = new URL(request.url);
    const parsed = manageSlotsQuerySchema.safeParse({
      date: searchParams.get("date"),
      tz: searchParams.get("tz"),
    });
    if (!parsed.success) {
      throw validationError(zodToFields(parsed.error));
    }

    const slotQuery = await rescheduleSlotQuery(bookingId);
    const slots = slotsForDay(slotQuery, parsed.data.tz, parsed.data.date);

    return NextResponse.json({
      date: parsed.data.date,
      timezone: parsed.data.tz,
      slots,
    });
  } catch (error) {
    return handleRouteError(error, "api.manage.slots");
  }
}
