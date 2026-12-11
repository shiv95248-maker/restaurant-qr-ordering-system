// Shared action dispatcher: used by the Vercel serverless handler
// (`api/actions.js`) and the local dev server (`server.js`).
//
// Protocol (same envelope the Muse Space client used):
//   POST { action, args }  ->  { data } on success, { error } on failure.
import { z } from "zod";
import { Actions } from "./actions.js";
import { readSeed } from "./store.js";

export async function handleAction(store, seedPath, body) {
  const { action, args } = body ?? {};
  const def = Actions[action];
  if (!def) {
    return { status: 404, body: { error: `Unknown action: ${action}` } };
  }
  try {
    const parsed = def.request.parse(args ?? {});
    const seed = await readSeed(seedPath);
    const data = await def.handler(store, parsed, seed);
    const out = def.response.parse(data);
    return { status: 200, body: { data: out } };
  } catch (e) {
    const message =
      e instanceof z.ZodError
        ? (e.issues[0]?.message ?? "Invalid request.")
        : e instanceof Error
          ? e.message
          : "Something went wrong.";
    return { status: 400, body: { error: message } };
  }
}
