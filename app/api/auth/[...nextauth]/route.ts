import { NextRequest } from "next/server";
import { handlers } from "@/lib/auth";
import { handleRouteError } from "@/lib/errors";
import { AUTH_BODY_LIMIT, readBodyBytes } from "@/lib/http/body";

export const { GET } = handlers;

/**
 * Auth.js reads the whole posted form before it checks anything, and the
 * sign-in post needs no session, so cap the body here first: a request past
 * AUTH_BODY_LIMIT gets a 413 without being buffered or reaching bcrypt.
 */
export async function POST(request: NextRequest): Promise<Response> {
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await readBodyBytes(request, AUTH_BODY_LIMIT);
  } catch (error) {
    return handleRouteError(error, "api.auth.post");
  }
  return handlers.POST(
    new NextRequest(request.url, {
      method: request.method,
      headers: request.headers,
      body: body.byteLength > 0 ? body : undefined,
    }),
  );
}
