// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DateTime } from "luxon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReschedulePanel } from "@/components/manage/ReschedulePanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function dayLabel(date: string): RegExp {
  return new RegExp(`^${DateTime.fromISO(date).toFormat("MMMM d")}, times`);
}

const month = DateTime.utc().toFormat("yyyy-LL");
const first = `${month}-10`;
const second = `${month}-11`;
const days = {
  days: [
    { date: first, hasSlots: true },
    { date: second, hasSlots: true },
  ],
};

function slotsFor(date: string, time: string) {
  return {
    slots: [{ startUtc: `${date}T${time}:00Z`, endUtc: `${date}T${time}:30Z` }],
  };
}

describe("ReschedulePanel", () => {
  it("keeps the times of the newest selected day when an older answer lands late", async () => {
    let releaseFirst!: (response: Response) => void;
    const slowFirst = new Promise<Response>((done) => {
      releaseFirst = done;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://localhost");
        if (url.pathname.endsWith("/availability")) return json(days);
        if (url.searchParams.get("date") === first) return slowFirst;
        return json(slotsFor(second, "09:00"));
      }),
    );

    const user = userEvent.setup();
    render(
      <ReschedulePanel token="tok" eventName="Intro" initialTimezone="UTC" />,
    );

    await user.click(
      await screen.findByRole("gridcell", { name: dayLabel(first) }),
    );
    await user.click(screen.getByRole("gridcell", { name: dayLabel(second) }));
    expect(
      await screen.findByRole("button", { name: /9:00/ }),
    ).toBeInTheDocument();

    await act(async () => {
      releaseFirst(json(slotsFor(first, "14:00")));
      await slowFirst;
    });

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /2:00|14:00/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /9:00/ })).toBeInTheDocument();
  });

  it("stops loading when the availability request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );

    render(
      <ReschedulePanel token="tok" eventName="Intro" initialTimezone="UTC" />,
    );

    // The skeleton gives way to the (empty) day grid instead of spinning on.
    expect(await screen.findByRole("grid")).toBeInTheDocument();
  });
});
