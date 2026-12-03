/**
 * Server-side proxy to the Aftercode API.
 *
 * The browser only ever talks to this origin; BACKEND_URL (and every API key
 * the backend holds) stays on the server. The target host is fixed by
 * configuration and only the /api/* path is forwarded.
 */

const BACKEND_URL = (process.env.BACKEND_URL ?? "http://localhost:8000").replace(/\/$/, "");
// Séance answers and simulations wait on a language model; allow the platform maximum on serverless hosts.
export const maxDuration = 300;
const FORWARDED_RESPONSE_HEADERS = ["content-type", "content-disposition"];

async function forward(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) {
    return Response.json(
      { error: { code: "not_found", message: "Not found.", details: {} } },
      { status: 404 },
    );
  }
  const init: RequestInit = {
    method: request.method,
    headers: {
      accept: request.headers.get("accept") ?? "application/json",
      "content-type": request.headers.get("content-type") ?? "application/json",
    },
    cache: "no-store",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.text();
  }
  try {
    const upstream = await fetch(`${BACKEND_URL}${url.pathname}${url.search}`, init);
    const headers = new Headers();
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json(
      {
        error: {
          code: "backend_unreachable",
          message: "The Aftercode API cannot be reached. Is the backend running?",
          details: {},
        },
      },
      { status: 502 },
    );
  }
}

export const GET = forward;
export const POST = forward;
