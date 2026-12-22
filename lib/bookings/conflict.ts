import { Prisma } from "@prisma/client";

// The booking_no_overlap exclusion constraint (SQLSTATE 23P01) is the
// authoritative double-booking guard. Detect it across both the typed client
// path (unknown-request error carrying the message) and any raw path (known
// request error P2010 exposing meta.code).
export function isSlotConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { code?: string; message?: string } | undefined;
    if (
      meta?.code === "23P01" ||
      (typeof meta?.message === "string" &&
        meta.message.includes("booking_no_overlap"))
    ) {
      return true;
    }
  }
  if (error instanceof Error) {
    return (
      error.message.includes("23P01") ||
      error.message.includes("booking_no_overlap")
    );
  }
  return false;
}

// A guarded update (`where` includes the current status) that matches no row
// surfaces as P2025. We use it to detect that a concurrent transition changed
// the booking out from under us between the status read and the update.
export function isRecordNotFound(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2025"
  );
}

// A unique index rejected the write (P2002). Pass the index name, e.g.
// `EventType_slug_key`, to tell one unique column from another. Prisma reports
// the index in the message and, depending on the driver, in `meta`; with the
// pg adapter the column list in `meta.target` may be absent.
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }
  return (
    error.message.includes(constraint) ||
    JSON.stringify(error.meta ?? {}).includes(constraint)
  );
}

// A foreign key refused the write (P2003), e.g. deleting a row that another
// table still references under ON DELETE RESTRICT. Pass the constraint name,
// e.g. `Booking_eventTypeId_fkey`; like unique violations, the pg adapter
// reports it in the message or in `meta` depending on the path.
export function isForeignKeyViolation(
  error: unknown,
  constraint: string,
): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2003"
  ) {
    return false;
  }
  return (
    error.message.includes(constraint) ||
    JSON.stringify(error.meta ?? {}).includes(constraint)
  );
}
