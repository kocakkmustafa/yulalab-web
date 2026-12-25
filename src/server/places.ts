/**
 * YL-092: how many requests of one kind may use the database at the same moment. On a Cloudflare Worker every request has a
 * connection of its own (database-scope.ts), and what needs no proof of work must leave room for the forms.
 *
 * It counts inside one server only: the host may run several, and each has its own places. Nothing about the caller is kept.
 */
/** `deliveries`: what the mail provider sends to /api/mail/events, held in memory until its signature is checked. */
/** `counts`: fewer, because every server may knock at the same moment and a refused connection takes a place of the whole database until it is refused. */
export type Kind = "links" | "counts" | "deliveries";
const PLACES: Readonly<Record<Kind, number>> = { links: 4, counts: 2, deliveries: 4 };
/** Longer than a holder takes (connection 5 s, its check 3 s, up to three answers of 3 s, goodbye 1 s): the place of a request the runtime ended itself is free again then. */
export const HELD_AT_MOST_MS = 20_000;
const LOOK_AGAIN_MS = 25;

const held: Record<Kind, Map<symbol, number>> = { links: new Map(), counts: new Map(), deliveries: new Map() };

export class NoPlaceError extends Error {
  constructor() {
    super("no place free");
    this.name = "NoPlaceError";
  }
}

function take(kind: Kind): symbol | null {
  const now = Date.now();
  for (const [holder, until] of held[kind]) if (until <= now) held[kind].delete(holder);
  if (held[kind].size >= PLACES[kind]) return null;
  const holder = Symbol(kind);
  held[kind].set(holder, now + HELD_AT_MOST_MS);
  return holder;
}

/** Runs `work` in one of the places, waiting up to `waitMs` for it; then NoPlaceError, and `work` never began. */
export async function inPlace<T>(kind: Kind, waitMs: number, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + waitMs;
  let holder = take(kind);
  while (!holder) {
    if (Date.now() >= until) throw new NoPlaceError();
    // Each looks for itself: in the Workers runtime one request cannot wake another.
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    holder = take(kind);
  }
  try {
    return await work();
  } finally {
    held[kind].delete(holder);
  }
}
