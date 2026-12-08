import { NextResponse } from "next/server";
import { isUniqueViolation } from "@/lib/bookings/conflict";
import { prisma } from "@/lib/db";
import {
  errorResponse,
  handleRouteError,
  unauthorized,
  validationError,
} from "@/lib/errors";
import { getSessionHost } from "@/lib/queries/host";
import {
  EVENT_TYPE_RESPONSE_SELECT,
  SLUG_IN_USE,
  SLUG_UNIQUE_INDEX,
  questionCreateRows,
} from "@/lib/queries/eventTypes";
import { listAllEventTypes } from "@/lib/queries/eventTypes";
import { eventTypeCreateSchema } from "@/lib/validation/eventType";
import { zodToFields } from "@/lib/validation/common";
import { HOST_BODY_LIMIT, readJsonBody } from "@/lib/http/body";

export async function GET(): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();
    const eventTypes = await listAllEventTypes(host.id);
    return NextResponse.json({ eventTypes });
  } catch (error) {
    return handleRouteError(error, "api.event-types.list");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const body: unknown = await readJsonBody(request, HOST_BODY_LIMIT);
    const parsed = eventTypeCreateSchema.safeParse(body);
    if (!parsed.success) {
      throw validationError(zodToFields(parsed.error));
    }

    const existing = await prisma.eventType.findUnique({
      where: { slug: parsed.data.slug },
      select: { id: true },
    });
    if (existing) {
      throw validationError({ slug: SLUG_IN_USE });
    }

    const { questions, ...scalars } = parsed.data;
    const eventType = await prisma.eventType.create({
      data: {
        ...scalars,
        hostId: host.id,
        questions: { create: questionCreateRows(questions ?? []) },
      },
      select: EVENT_TYPE_RESPONSE_SELECT,
    });
    return NextResponse.json({ eventType }, { status: 201 });
  } catch (error) {
    // The check above can lose a race with a concurrent create or rename;
    // the unique index is the authority.
    if (isUniqueViolation(error, SLUG_UNIQUE_INDEX)) {
      return errorResponse(validationError({ slug: SLUG_IN_USE }));
    }
    return handleRouteError(error, "api.event-types.create");
  }
}
