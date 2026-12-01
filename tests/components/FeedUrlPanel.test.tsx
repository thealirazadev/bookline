// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedUrlPanel } from "@/components/dashboard/FeedUrlPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OLD_URL = "https://book.example.com/api/ical/old";
const NEW_URL = "https://book.example.com/api/ical/new";

describe("FeedUrlPanel", () => {
  it("asks before resetting, then shows the new URL", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ feedUrl: NEW_URL }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<FeedUrlPanel initialUrl={OLD_URL} />);

    expect(screen.getByLabelText("iCal feed URL")).toHaveValue(OLD_URL);
    await user.click(screen.getByRole("button", { name: "Reset feed URL" }));
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Reset URL" }));

    expect(fetchMock).toHaveBeenCalledWith("/api/host/feed-token", {
      method: "POST",
    });
    expect(screen.getByLabelText("iCal feed URL")).toHaveValue(NEW_URL);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "The old URL no longer works",
    );
  });

  it("keeps the current URL when the reset is dismissed", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<FeedUrlPanel initialUrl={OLD_URL} />);

    await user.click(screen.getByRole("button", { name: "Reset feed URL" }));
    await user.click(screen.getByRole("button", { name: "Keep current URL" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText("iCal feed URL")).toHaveValue(OLD_URL);
  });

  it("shows the server's message and keeps the old URL on failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: "UNAUTHORIZED", message: "You need to sign in to do that." },
          }),
          { status: 401 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<FeedUrlPanel initialUrl={OLD_URL} />);

    await user.click(screen.getByRole("button", { name: "Reset feed URL" }));
    await user.click(screen.getByRole("button", { name: "Reset URL" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "You need to sign in to do that.",
    );
    expect(screen.getByLabelText("iCal feed URL")).toHaveValue(OLD_URL);
  });
});
