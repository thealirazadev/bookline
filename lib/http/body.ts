import { payloadTooLarge } from "@/lib/errors";

// Route handlers in the App Router get no body-size limit from Next.js, so a
// bare `request.json()` buffers whatever a client sends before zod ever sees
// it. Every JSON route reads its body through `readJsonBody` with a ceiling
// sized well above the largest valid payload for that route.

/** POST /api/bookings: 25 intake answers of up to 2000 characters, plus slack. */
export const BOOKING_BODY_LIMIT = 256 * 1024;
/** Manage-link cancel and reschedule: a reason of at most 500 characters. */
export const MANAGE_BODY_LIMIT = 16 * 1024;
/** Signed-in host writes (event types with questions, availability, overrides). */
export const HOST_BODY_LIMIT = 1024 * 1024;

/**
 * Read and parse a JSON request body of at most `maxBytes` bytes.
 *
 * A declared Content-Length over the limit is refused before any byte is read;
 * otherwise the stream is consumed chunk by chunk and abandoned as soon as it
 * passes the limit, so a chunked or lying client cannot make the server buffer
 * more than `maxBytes`. Either way the caller gets a 413 PAYLOAD_TOO_LARGE.
 *
 * An empty body, invalid UTF-8, or malformed JSON returns `fallback`, matching
 * the `request.json().catch(() => fallback)` contract the routes relied on, so
 * schema validation still produces the field-level 400.
 */
export async function readJsonBody(
  request: Request,
  maxBytes: number,
  fallback: unknown = null,
): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim())) {
    if (Number(declared.trim()) > maxBytes) throw payloadTooLarge(maxBytes);
  }

  if (!request.body) return fallback;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw payloadTooLarge(maxBytes);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fallback;
  }
  if (text.trim() === "") return fallback;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fallback;
  }
}
