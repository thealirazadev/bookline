import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { readBodyBytes, readJsonBody } from "@/lib/http/body";

const URL_ = "http://localhost/api/test";

function jsonRequest(
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(URL_, { method: "POST", body, headers });
}

/** A chunked body with no Content-Length, like a streaming client sends. */
function streamedRequest(chunks: Uint8Array[], onPull?: () => void): Request {
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.();
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
  });
  return new Request(URL_, {
    method: "POST",
    body: stream,
    // Required by undici for a stream body.
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

async function expectTooLarge(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe("PAYLOAD_TOO_LARGE");
}

describe("readJsonBody", () => {
  it("parses a body under the limit", async () => {
    await expect(readJsonBody(jsonRequest('{"a":1}'), 64)).resolves.toEqual({
      a: 1,
    });
  });

  it("accepts a body exactly at the limit", async () => {
    const body = JSON.stringify({ a: "x".repeat(10) });
    await expect(readJsonBody(jsonRequest(body), body.length)).resolves.toEqual(
      {
        a: "x".repeat(10),
      },
    );
  });

  it("refuses a declared Content-Length over the limit without reading", async () => {
    const request = jsonRequest("{}", { "content-length": "1048577" });
    const read = vi.spyOn(request, "body", "get");

    await expectTooLarge(readJsonBody(request, 1024));
    expect(read).not.toHaveBeenCalled();
  });

  it("stops reading a streamed body once it passes the limit", async () => {
    const chunk = new Uint8Array(1024).fill(0x20);
    let pulls = 0;
    const request = streamedRequest(
      Array.from({ length: 100 }, () => chunk),
      () => {
        pulls += 1;
      },
    );

    await expectTooLarge(readJsonBody(request, 4 * 1024));
    // Never drains the 100 KB the client offered.
    expect(pulls).toBeLessThan(10);
  });

  it("counts bytes, not characters", async () => {
    // 40 three-byte characters: 40 chars but 120 bytes of UTF-8.
    const body = JSON.stringify({ a: "€".repeat(40) });
    await expectTooLarge(
      readJsonBody(streamedRequest([new TextEncoder().encode(body)]), 100),
    );
  });

  it("returns the fallback for an empty body", async () => {
    await expect(
      readJsonBody(new Request(URL_, { method: "POST" }), 64, {}),
    ).resolves.toEqual({});
    await expect(readJsonBody(jsonRequest("  "), 64)).resolves.toBeNull();
  });

  it("returns the fallback for malformed JSON or invalid UTF-8", async () => {
    await expect(readJsonBody(jsonRequest("{nope"), 64)).resolves.toBeNull();
    const invalid = streamedRequest([new Uint8Array([0x7b, 0xff, 0x7d])]);
    await expect(readJsonBody(invalid, 64, {})).resolves.toEqual({});
  });
});

describe("readBodyBytes", () => {
  it("returns the raw bytes, whatever the content type", async () => {
    const bytes = new Uint8Array([0xff, 0x00, 0x61]);
    const request = new Request(URL_, { method: "POST", body: bytes });
    await expect(readBodyBytes(request, 3)).resolves.toEqual(bytes);
  });

  it("reads an absent body as zero bytes", async () => {
    const request = new Request(URL_, { method: "POST" });
    await expect(readBodyBytes(request, 3)).resolves.toHaveLength(0);
  });

  it("refuses one byte over the limit", async () => {
    await expectTooLarge(readBodyBytes(jsonRequest("abcd"), 3));
  });
});
