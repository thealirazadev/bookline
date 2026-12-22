// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DateTime } from "luxon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookingPage } from "@/components/booking/BookingPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const EVENT_TYPE = {
  slug: "intro",
  name: "Intro Call",
  description: "",
  durationMin: 30,
  questions: [],
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function deferred(): {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
} {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function slotsFor(date: string, time: string) {
  return {
    slots: [{ startUtc: `${date}T${time}:00Z`, endUtc: `${date}T${time}:30Z` }],
  };
}

function dayLabel(date: string): RegExp {
  return new RegExp(`^${DateTime.fromISO(date).toFormat("MMMM d")}, times`);
}

describe("BookingPage", () => {
  it("keeps the times of the newest selected day when an older answer lands late", async () => {
    // Pin the zone so every request and label below is in UTC.
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      ...new Intl.DateTimeFormat().resolvedOptions(),
      timeZone: "UTC",
    });
    const month = DateTime.utc().toFormat("yyyy-LL");
    const first = `${month}-10`;
    const second = `${month}-11`;
    const slowFirst = deferred();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://localhost");
        if (url.pathname === "/api/availability") {
          return json({
            days: [
              { date: first, hasSlots: true },
              { date: second, hasSlots: true },
            ],
          });
        }
        const date = url.searchParams.get("date");
        if (date === first) return slowFirst.promise;
        return json(slotsFor(second, "09:00"));
      }),
    );

    const user = userEvent.setup();
    render(<BookingPage eventType={EVENT_TYPE} />);

    await user.click(
      await screen.findByRole("gridcell", { name: dayLabel(first) }),
    );
    await user.click(screen.getByRole("gridcell", { name: dayLabel(second) }));
    expect(
      await screen.findByRole("button", { name: /9:00/ }),
    ).toBeInTheDocument();

    // The answer for the day the visitor already left arrives last.
    await act(async () => {
      slowFirst.resolve(json(slotsFor(first, "14:00")));
      await slowFirst.promise;
    });

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /2:00|14:00/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /9:00/ })).toBeInTheDocument();
  });
});
