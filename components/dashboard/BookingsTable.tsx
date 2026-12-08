"use client";

import { DateTime } from "luxon";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import type { DashboardBooking } from "@/lib/queries/bookings";

interface BookingsTableProps {
  upcoming: DashboardBooking[];
  /** One page of past bookings, newest first. */
  past: DashboardBooking[];
  /** 1-based page of `past`; any page after the first opens the past tab. */
  pastPage?: number;
  /** Whether an older page of past bookings exists. */
  pastHasMore?: boolean;
  hostTimezone: string;
}

const PAGER_LINK =
  "rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";

type Tab = "upcoming" | "past";

function formatWhen(iso: string, timezone: string): string {
  return DateTime.fromISO(iso, { zone: "utc" })
    .setZone(timezone)
    .toFormat("ccc, LLL d, yyyy 'at' h:mm a");
}

export function BookingsTable({
  upcoming,
  past,
  pastPage = 1,
  pastHasMore = false,
  hostTimezone,
}: BookingsTableProps) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(pastPage > 1 ? "past" : "upcoming");
  const [cancelTarget, setCancelTarget] = useState<DashboardBooking | null>(
    null,
  );
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = tab === "upcoming" ? upcoming : past;

  async function handleCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/host/bookings/${cancelTarget.id}/cancel`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error?.message ?? "Cancellation failed.");
      }
      setCancelTarget(null);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancellation failed.");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Bookings" className="flex gap-2 border-b border-border">
        {(["upcoming", "past"] as const).map((value) => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium capitalize focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
              tab === value
                ? "border-accent text-fg"
                : "border-transparent text-fg-muted hover:text-fg"
            }`}
          >
            {value}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <EmptyState
          heading={tab === "upcoming" ? "No upcoming bookings" : "No past bookings"}
          message={
            tab === "upcoming"
              ? "New bookings will appear here."
              : "Past bookings will appear here."
          }
        />
      ) : (
        <>
          <table className="hidden w-full border-collapse text-sm md:table">
            <thead>
              <tr className="border-b border-border text-left text-fg-muted">
                <th className="py-2 pr-4 font-medium">When</th>
                <th className="py-2 pr-4 font-medium">Event</th>
                <th className="py-2 pr-4 font-medium">Invitee</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((booking) => (
                <tr
                  key={booking.id}
                  className="border-b border-border hover:bg-surface-2"
                >
                  <td className="py-3 pr-4 tabular-nums">
                    {formatWhen(booking.startUtc, hostTimezone)}
                  </td>
                  <td className="py-3 pr-4">{booking.eventTypeName}</td>
                  <td className="max-w-[16rem] py-3 pr-4">
                    <div className="break-words">{booking.inviteeName}</div>
                    <div className="break-words text-fg-muted">
                      {booking.inviteeEmail}
                    </div>
                  </td>
                  <td className="py-3 pr-4">
                    <Badge
                      tone={
                        booking.status === "cancelled" ? "cancelled" : "confirmed"
                      }
                    >
                      {booking.status}
                    </Badge>
                  </td>
                  <td className="py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Link
                        href={`/dashboard/bookings/${booking.id}`}
                        className="rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        Details
                      </Link>
                      {tab === "upcoming" && booking.status === "confirmed" ? (
                        <button
                          type="button"
                          onClick={() => setCancelTarget(booking)}
                          className="rounded-md px-2 py-1 text-sm font-medium text-danger hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <ul className="flex flex-col gap-3 md:hidden">
            {rows.map((booking) => (
              <li
                key={booking.id}
                className="rounded-md border border-border bg-surface p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">{booking.eventTypeName}</span>
                  <Badge
                    tone={
                      booking.status === "cancelled" ? "cancelled" : "confirmed"
                    }
                  >
                    {booking.status}
                  </Badge>
                </div>
                <p className="mt-1 text-sm tabular-nums text-fg-muted">
                  {formatWhen(booking.startUtc, hostTimezone)}
                </p>
                <p className="mt-1 text-sm">{booking.inviteeName}</p>
                <div className="mt-2 flex items-center gap-1">
                  <Link
                    href={`/dashboard/bookings/${booking.id}`}
                    className="rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    Details
                  </Link>
                  {tab === "upcoming" && booking.status === "confirmed" ? (
                    <button
                      type="button"
                      onClick={() => setCancelTarget(booking)}
                      className="rounded-md px-2 py-1 text-sm font-medium text-danger hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          <p className="text-xs text-fg-muted">Times shown in {hostTimezone}</p>
        </>
      )}

      {tab === "past" && (pastPage > 1 || pastHasMore) ? (
        <nav
          aria-label="Past bookings pages"
          className="flex items-center justify-between gap-3"
        >
          {pastPage > 1 ? (
            <Link
              href={`/dashboard?past=${pastPage - 1}`}
              className={PAGER_LINK}
            >
              Newer bookings
            </Link>
          ) : (
            <span />
          )}
          <span className="text-sm text-fg-muted">Page {pastPage}</span>
          {pastHasMore ? (
            <Link
              href={`/dashboard?past=${pastPage + 1}`}
              className={PAGER_LINK}
            >
              Older bookings
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      {cancelTarget ? (
        <ConfirmDialog
          title="Cancel this booking?"
          message={`${cancelTarget.inviteeName} will be emailed a cancellation. This cannot be undone.`}
          confirmLabel={cancelling ? "Cancelling..." : "Cancel booking"}
          loading={cancelling}
          onConfirm={handleCancel}
          onClose={() => setCancelTarget(null)}
        />
      ) : null}
    </div>
  );
}
