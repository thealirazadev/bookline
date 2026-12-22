import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { handleRouteError, notFound, unauthorized } from "@/lib/errors";
import { getSessionHost } from "@/lib/queries/host";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const { id } = await params;
    // One statement scoped to the host: a row that is missing, someone
    // else's, or removed by a concurrent delete is a 404, never a 500.
    const { count } = await prisma.dateOverride.deleteMany({
      where: { id, hostId: host.id },
    });
    if (count === 0) throw notFound();
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleRouteError(error, "api.host.overrides.delete");
  }
}
