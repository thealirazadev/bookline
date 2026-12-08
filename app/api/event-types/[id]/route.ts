import { NextResponse } from "next/server";
import { isUniqueViolation } from "@/lib/bookings/conflict";
import { prisma } from "@/lib/db";
import {
  ApiError,
  errorResponse,
  handleRouteError,
  notFound,
  unauthorized,
  validationError,
} from "@/lib/errors";
import {
  EVENT_TYPE_RESPONSE_SELECT,
  SLUG_IN_USE,
  SLUG_UNIQUE_INDEX,
  getEventTypeById,
  questionCreateRows,
} from "@/lib/queries/eventTypes";
import { getSessionHost } from "@/lib/queries/host";
import { eventTypePatchSchema } from "@/lib/validation/eventType";
import { zodToFields } from "@/lib/validation/common";
import { HOST_BODY_LIMIT, readJsonBody } from "@/lib/http/body";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const { id } = await params;
    const existing = await getEventTypeById(id, host.id);
    if (!existing) throw notFound();

    const body: unknown = await readJsonBody(request, HOST_BODY_LIMIT);
    const parsed = eventTypePatchSchema.safeParse(body);
    if (!parsed.success) {
      throw validationError(zodToFields(parsed.error));
    }

    if (parsed.data.slug && parsed.data.slug !== existing.slug) {
      const clash = await prisma.eventType.findUnique({
        where: { slug: parsed.data.slug },
        select: { id: true },
      });
      if (clash) throw validationError({ slug: SLUG_IN_USE });
    }

    const { questions, ...scalars } = parsed.data;
    // Replace the question set atomically only when it is supplied; an absent
    // `questions` leaves the existing questions untouched.
    const eventType = await prisma.$transaction(async (tx) => {
      if (questions !== undefined) {
        await tx.intakeQuestion.deleteMany({ where: { eventTypeId: id } });
        await tx.intakeQuestion.createMany({
          data: questionCreateRows(questions).map((row) => ({
            ...row,
            eventTypeId: id,
          })),
        });
      }
      return tx.eventType.update({
        where: { id },
        data: scalars,
        select: EVENT_TYPE_RESPONSE_SELECT,
      });
    });
    return NextResponse.json({ eventType });
  } catch (error) {
    // The clash check above can lose a race with a concurrent create or
    // rename; the unique index is the authority.
    if (isUniqueViolation(error, SLUG_UNIQUE_INDEX)) {
      return errorResponse(validationError({ slug: SLUG_IN_USE }));
    }
    return handleRouteError(error, "api.event-types.update");
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const { id } = await params;
    const existing = await getEventTypeById(id, host.id);
    if (!existing) throw notFound();

    const bookingCount = await prisma.booking.count({
      where: { eventTypeId: id },
    });
    if (bookingCount > 0) {
      throw new ApiError("VALIDATION_ERROR", {
        status: 409,
        message: "This event type has bookings. Deactivate it instead.",
      });
    }

    await prisma.eventType.delete({ where: { id } });
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleRouteError(error, "api.event-types.delete");
  }
}
