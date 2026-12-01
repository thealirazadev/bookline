import { pathToFileURL } from "node:url";
import { logger } from "@/lib/logger";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface JobLoop {
  /** Start ticking. Calling it again while running is a no-op. */
  start(): void;
  /** Stop ticking; a tick already in progress runs to completion. */
  stop(): void;
}

/**
 * The in-process interval every background job uses: one tick every
 * `intervalMs`, a tick skipped while the previous one is still working, and a
 * failed tick logged under `errorEvent` without stopping the loop.
 */
export function createJobLoop(
  run: () => Promise<unknown>,
  { errorEvent, intervalMs = 60_000 }: { errorEvent: string; intervalMs?: number },
): JobLoop {
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        if (running) return; // skip if the previous tick is still working
        running = true;
        run()
          .catch((error: unknown) => {
            logger.error({ event: errorEvent, message: errorMessage(error) });
          })
          .finally(() => {
            running = false;
          });
      }, intervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export interface OneShotJob {
  /** One pass of the job; resolves to the number of items it delivered. */
  run: () => Promise<number>;
  /** Logged with code SENT_<count> when the pass finishes. */
  doneEvent: string;
  /** Logged when the pass throws; the process then exits non-zero. */
  errorEvent: string;
  /** Always awaited last, e.g. to close the database pool so the process exits. */
  cleanup: () => Promise<void>;
}

/**
 * Run one pass when the module at `moduleUrl` is the process entry point
 * (`tsx jobs/<job>.ts`, the cron path), and do nothing when it is imported.
 * Returns the pass so callers and tests can await it.
 */
export function runOnceIfEntrypoint(
  moduleUrl: string,
  job: OneShotJob,
  entry: string | undefined = process.argv[1],
): Promise<void> | null {
  if (!entry || moduleUrl !== pathToFileURL(entry).href) return null;
  return job
    .run()
    .then((count) => {
      logger.info({ event: job.doneEvent, code: `SENT_${count}` });
    })
    .catch((error: unknown) => {
      logger.error({ event: job.errorEvent, message: errorMessage(error) });
      process.exitCode = 1;
    })
    .finally(job.cleanup);
}
