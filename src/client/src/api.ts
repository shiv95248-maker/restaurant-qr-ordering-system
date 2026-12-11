// Standalone RPC client for the Vercel deployment of the Restaurant QR
// Ordering System.
//
// Same call shape as the Muse Space client it replaces: `api.<action>(args)`
// POSTs `{action, args}` to `/api/actions` and resolves with the action's
// typed `data`. The server answers `{data}` on success and `{error}` (with
// a non-2xx status) on failure — the same envelope the Space client used.
//
// `import type { Actions }` is type-only by design: the client bundle never
// pulls in any server runtime. With `verbatimModuleSyntax: true`, dropping
// `type` is a compile error.

import type { Actions } from "../../server/src/actions";
import type { z } from "zod";

type ActionClient = {
  [K in keyof typeof Actions]: (
    args: z.infer<(typeof Actions)[K]["request"]>,
  ) => Promise<z.infer<(typeof Actions)[K]["response"]>>;
};

export type ApiRequest<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Parameters<C[K]>[0];

export type ApiResponse<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Awaited<ReturnType<C[K]>>;

export class ActionError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ActionError";
    this.status = status;
  }
}

const ENDPOINT = "/api/actions";

async function callAction(name: string, args: unknown): Promise<unknown> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: name, args: args ?? {} }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (
    !res.ok ||
    (body !== null &&
      typeof body === "object" &&
      "error" in body &&
      (body as { error?: unknown }).error)
  ) {
    const message =
      body !== null && typeof body === "object" && "error" in body
        ? String((body as { error?: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ActionError(message, res.status);
  }
  return (body as { data?: unknown }).data;
}

export const api = new Proxy({} as ActionClient, {
  get(_target, name) {
    // Symbol keys and promise-protocol property names must NOT resolve to
    // a phantom action (same hazard the Space client guards against).
    if (typeof name !== "string") return undefined;
    if (name === "then" || name === "catch" || name === "finally") {
      return undefined;
    }
    return (args: unknown) => callAction(name, args);
  },
}) as ActionClient;
