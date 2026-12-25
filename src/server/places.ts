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
/** Who has not looked for so long may have been ended by the runtime: the others pass it, and later it is forgotten. */
const PASSED_AFTER_MS = 250;
const FORGOTTEN_AFTER_MS = 10_000;

const held: Record<Kind, Map<symbol, number>> = { links: new Map(), counts: new Map(), deliveries: new Map() };
/** Who waits, in the order they came, with the moment of the last look. */
const waiting: Record<Kind, Map<symbol, number>> = { links: new Map(), counts: new Map(), deliveries: new Map() };

export class NoPlaceError extends Error {
  constructor() {
    super("no place free");
    this.name = "NoPlaceError";
  }
}

/** A place for `holder`, unless there are only as many as others wait for who came before: nobody is overtaken until the time is up. */
function take(kind: Kind, holder: symbol): boolean {
  const now = Date.now();
  for (const [holder, until] of held[kind]) if (until <= now) held[kind].delete(holder);
  let free = PLACES[kind] - held[kind].size;
  // It ends with the last free place: a look costs a few steps, however many wait.
  if (free > 0) for (const [other, looked] of waiting[kind]) {
    if (other === holder) break;
    if (now - looked > FORGOTTEN_AFTER_MS) waiting[kind].delete(other);
    else if (now - looked <= PASSED_AFTER_MS && (free -= 1) <= 0) break;
  }
  if (free <= 0) {
    waiting[kind].set(holder, now);
    return false;
  }
  waiting[kind].delete(holder);
  held[kind].set(holder, now + HELD_AT_MOST_MS);
  return true;
}

/** Runs `work` in one of the places, waiting up to `waitMs` for it; then NoPlaceError, and `work` never began. */
export async function inPlace<T>(kind: Kind, waitMs: number, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + waitMs;
  const holder = Symbol(kind);
  while (!take(kind, holder)) {
    if (Date.now() >= until) {
      waiting[kind].delete(holder);
      throw new NoPlaceError();
    }
    // Each looks for itself: in the Workers runtime one request cannot wake another.
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  try {
    return await work();
  } finally {
    held[kind].delete(holder);
  }
}
