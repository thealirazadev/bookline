import { redirect } from "next/navigation";
import { BookingsTable } from "@/components/dashboard/BookingsTable";
import { listDashboardBookings, parsePageParam } from "@/lib/queries/bookings";
import { getSessionHost } from "@/lib/queries/host";

export const dynamic = "force-dynamic";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const host = await getSessionHost();
  if (!host) redirect("/login");

  const { past: pastParam } = await searchParams;
  const { upcoming, past, pastPage, pastHasMore } = await listDashboardBookings(
    host.id,
    new Date(),
    {
      pastPage: parsePageParam(pastParam),
    },
  );

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-[1.75rem] font-bold leading-tight">Bookings</h1>
      <BookingsTable
        upcoming={upcoming}
        past={past}
        pastPage={pastPage}
        pastHasMore={pastHasMore}
        hostTimezone={host.timezone}
      />
    </section>
  );
}
