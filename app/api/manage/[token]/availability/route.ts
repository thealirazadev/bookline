import { NextResponse } from "next/server";
import { rescheduleSlotQuery } from "@/lib/bookings/reschedule";
import { env } from "@/lib/env";
import { handleRouteError, tokenInvalid, validationError } from "@/lib/errors";
import { daysForMonth } from "@/lib/slots/engine";
import { verifyManageToken } from "@/lib/tokens";
import { manageAvailabilityQuerySchema } from "@/lib/validation/booking";
import { zodToFields } from "@/lib/validation/common";

/**
 * Which days of a month have a time this booking can move to. Unlike
 * /api/availability, the booking's own block does not count as busy.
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
    const parsed = manageAvailabilityQuerySchema.safeParse({
      month: searchParams.get("month"),
      tz: searchParams.get("tz"),
    });
    if (!parsed.success) {
      throw validationError(zodToFields(parsed.error));
    }

    const slotQuery = await rescheduleSlotQuery(bookingId);
    const days = daysForMonth(slotQuery, parsed.data.tz, parsed.data.month);

    return NextResponse.json({
      month: parsed.data.month,
      timezone: parsed.data.tz,
      days,
    });
  } catch (error) {
    return handleRouteError(error, "api.manage.availability");
  }
}
