import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJobLoop, runOnceIfEntrypoint } from "@/lib/jobs/loop";
import { logger } from "@/lib/logger";

describe("createJobLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("ticks once per interval and ignores a second start", async () => {
    const run = vi.fn(async () => 0);
    const loop = createJobLoop(run, { errorEvent: "t.loop_error" });

    loop.start();
    loop.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("skips a tick while the previous one is still working", async () => {
    let finish: () => void = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const loop = createJobLoop(run, {
      errorEvent: "t.loop_error",
      intervalMs: 1_000,
    });

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(run).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("logs a failed tick and keeps ticking", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const run = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(0);
    const loop = createJobLoop(run, {
      errorEvent: "t.loop_error",
      intervalMs: 1_000,
    });

    loop.start();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(error).toHaveBeenCalledWith({
      event: "t.loop_error",
      message: "db down",
    });
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("stops ticking after stop", async () => {
    const run = vi.fn(async () => 0);
    const loop = createJobLoop(run, {
      errorEvent: "t.loop_error",
      intervalMs: 1_000,
    });

    loop.start();
    loop.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("runOnceIfEntrypoint", () => {
  const entry = "/srv/bookline/jobs/example.ts";
  const moduleUrl = pathToFileURL(entry).href;

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  function job(run: () => Promise<number>) {
    return {
      run: vi.fn(run),
      doneEvent: "t.once",
      errorEvent: "t.once_error",
      cleanup: vi.fn(async () => {}),
    };
  }

  it("does nothing when the module is only imported", () => {
    const oneShot = job(async () => 0);
    expect(runOnceIfEntrypoint(moduleUrl, oneShot, "/other/entry.ts")).toBeNull();
    expect(runOnceIfEntrypoint(moduleUrl, oneShot, undefined)).toBeNull();
    expect(oneShot.run).not.toHaveBeenCalled();
  });

  it("runs one pass, logs the count and cleans up", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const oneShot = job(async () => 3);

    await runOnceIfEntrypoint(moduleUrl, oneShot, entry);

    expect(info).toHaveBeenCalledWith({ event: "t.once", code: "SENT_3" });
    expect(oneShot.cleanup).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBeUndefined();
  });

  it("exits non-zero and still cleans up when the pass fails", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const oneShot = job(async () => {
      throw new Error("relay gone");
    });

    await runOnceIfEntrypoint(moduleUrl, oneShot, entry);

    expect(error).toHaveBeenCalledWith({
      event: "t.once_error",
      message: "relay gone",
    });
    expect(process.exitCode).toBe(1);
    expect(oneShot.cleanup).toHaveBeenCalledTimes(1);
  });
});
