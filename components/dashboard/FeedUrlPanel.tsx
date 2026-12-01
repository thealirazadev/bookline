"use client";

import { useState } from "react";
import { CopyField } from "@/components/dashboard/CopyField";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

export function FeedUrlPanel({ initialUrl }: { initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl);
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleReset() {
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/host/feed-token", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.feedUrl !== "string") {
        throw new Error(data?.error?.message ?? "Could not reset the feed URL.");
      }
      setUrl(data.feedUrl);
      setConfirming(false);
      setNotice(
        "Feed URL reset. The old URL no longer works; re-subscribe your calendar with the new one.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not reset the feed URL.",
      );
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <CopyField label="iCal feed URL" value={url} />
      <div>
        <Button variant="secondary" onClick={() => setConfirming(true)}>
          Reset feed URL
        </Button>
      </div>
      {notice ? (
        <p role="status" className="text-sm text-fg-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title="Reset the feed URL?"
          message="The current URL stops working immediately. Any calendar subscribed to it will stop updating until you subscribe it to the new URL."
          confirmLabel={resetting ? "Resetting..." : "Reset URL"}
          cancelLabel="Keep current URL"
          loading={resetting}
          onConfirm={handleReset}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}
