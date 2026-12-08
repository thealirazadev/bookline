// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookingsTable } from "@/components/dashboard/BookingsTable";
import type { DashboardBooking } from "@/lib/queries/bookings";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(() => {
  cleanup();
});

function booking(id: string): DashboardBooking {
  return {
    id,
    eventTypeName: "Intro call",
    inviteeName: `Invitee ${id}`,
    inviteeEmail: `${id}@example.com`,
    startUtc: "2026-06-01T09:00:00Z",
    endUtc: "2026-06-01T09:30:00Z",
    status: "confirmed",
  };
}

describe("BookingsTable past paging", () => {
  it("opens on the past tab with links to the neighbouring pages", () => {
    render(
      <BookingsTable
        upcoming={[booking("u1")]}
        past={[booking("p1")]}
        pastPage={2}
        pastHasMore
        hostTimezone="UTC"
      />,
    );

    expect(screen.getByRole("tab", { name: "past" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const nav = screen.getByRole("navigation", { name: "Past bookings pages" });
    expect(nav).toHaveTextContent("Page 2");
    expect(
      screen.getByRole("link", { name: "Newer bookings" }),
    ).toHaveAttribute("href", "/dashboard?past=1");
    expect(
      screen.getByRole("link", { name: "Older bookings" }),
    ).toHaveAttribute("href", "/dashboard?past=3");
  });

  it("shows no pager when every past booking fits on the first page", () => {
    render(
      <BookingsTable
        upcoming={[]}
        past={[booking("p1")]}
        pastPage={1}
        pastHasMore={false}
        hostTimezone="UTC"
      />,
    );
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });
});
