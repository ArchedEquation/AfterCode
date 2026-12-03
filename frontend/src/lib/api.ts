"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** An error returned by the API, in its uniform envelope. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function parse<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  let code = "http_error";
  let message = `The request failed (${response.status}).`;
  let details: Record<string, unknown> = {};
  try {
    const body = await response.json();
    if (body?.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      details = body.error.details ?? {};
    }
  } catch {
    // Non-JSON error body: keep the generic message.
  }
  throw new ApiError(response.status, code, message, details);
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { signal, cache: "no-store" });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(0, "network_error", "The archive could not be reached. Check your connection.");
  }
  return parse<T>(response);
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, "network_error", "The archive could not be reached. Check your connection.");
  }
  return parse<T>(response);
}

export interface Resource<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

/**
 * Fetch a resource and keep it fresh.
 * `path = null` skips fetching; `pollMs` re-fetches on an interval while `shouldPoll(data)` holds;
 * `keepPrevious` leaves the last result visible while a new path (e.g. a changed filter) loads.
 */
export function useApi<T>(
  path: string | null,
  options: { pollMs?: number; shouldPoll?: (data: T | null) => boolean; keepPrevious?: boolean } = {},
): Resource<T> {
  const [state, setState] = useState<{ data: T | null; error: ApiError | null; loading: boolean; path: string | null }>({
    data: null,
    error: null,
    loading: path !== null,
    path,
  });
  const [nonce, setNonce] = useState(0);
  const { pollMs, shouldPoll, keepPrevious = false } = options;
  const shouldPollRef = useRef(shouldPoll);
  useEffect(() => {
    shouldPollRef.current = shouldPoll;
  });

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const load = async (first: boolean) => {
      if (first) {
        setState((s) =>
          s.path === path
            ? { ...s, loading: s.data === null }
            : keepPrevious
              ? { ...s, error: null, loading: true } // old data stays until the new path answers
              : { data: null, error: null, loading: true, path },
        );
      }
      try {
        const data = await apiGet<T>(path, controller.signal);
        if (cancelled) return;
        setState({ data, error: null, loading: false, path });
        if (pollMs && (shouldPollRef.current ? shouldPollRef.current(data) : true)) {
          timer = setTimeout(() => load(false), pollMs);
        }
      } catch (error) {
        if (cancelled || (error as Error).name === "AbortError") return;
        const apiError = error instanceof ApiError ? error : new ApiError(0, "unknown", (error as Error).message);
        setState((s) => ({ ...s, error: apiError, loading: false, path }));
        // Keep polling through transient failures so a restarted backend is picked up.
        if (pollMs && apiError.status !== 404) timer = setTimeout(() => load(false), pollMs * 2);
      }
    };
    load(true);
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [path, pollMs, keepPrevious, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const current = state.path === path;
  return {
    data: current || keepPrevious ? state.data : null,
    error: current ? state.error : null,
    loading: path !== null && (!current || state.loading),
    reload,
  };
}
