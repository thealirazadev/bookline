import { NextResponse } from "next/server";
import { isUniqueViolation } from "@/lib/bookings/conflict";
import { prisma } from "@/lib/db";
import {
  errorResponse,
  handleRouteError,
  unauthorized,
  validationError,
} from "@/lib/errors";
import { getBlackouts } from "@/lib/queries/availability";
import { getSessionHost } from "@/lib/queries/host";
import { blackoutSchema } from "@/lib/validation/availability";
import { zodToFields } from "@/lib/validation/common";
import { HOST_BODY_LIMIT, readJsonBody } from "@/lib/http/body";

const BLACKOUT_UNIQUE_INDEX = "BlackoutDate_hostId_date_key";

export async function GET(): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();
    const blackouts = await getBlackouts(host.id);
    return NextResponse.json({ blackouts });
  } catch (error) {
    return handleRouteError(error, "api.host.blackouts.get");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const body: unknown = await readJsonBody(request, HOST_BODY_LIMIT);
    const parsed = blackoutSchema.safeParse(body);
    if (!parsed.success) {
      throw validationError(zodToFields(parsed.error));
    }

    // The unique (hostId, date) index decides, so a double submit that races
    // past any read-then-write check still gets the field error, not a 500.
    await prisma.blackoutDate.create({
      data: { hostId: host.id, date: parsed.data.date },
    });

    const blackouts = await getBlackouts(host.id);
    return NextResponse.json({ blackouts });
  } catch (error) {
    if (isUniqueViolation(error, BLACKOUT_UNIQUE_INDEX)) {
      return errorResponse(
        validationError({ date: "That date is already blacked out." }),
      );
    }
    return handleRouteError(error, "api.host.blackouts.post");
  }
}
