/**
 * YL-076: the load and failure scenarios of roadmap 6.2 as data (docs/operations/load-scenarios.md).
 * Every number under `limits` is the roadmap's own, except the one marked OWN READING; none is changed to pass.
 */
import { localePath, SUPPORTED_LOCALES, type Locale } from "../../../src/i18n/locales";

export type Limits = {
  /** Unwanted server errors, cut connections and timeouts: share of all requests, strictly below. */
  serverErrorShareBelow?: number;
  /** Successful answers only. */
  readP95Ms?: number;
  writeP95Ms?: number;
  /** Legal and support pages: right body in every answer, and at least one answer. */
  legalAlwaysRight: true;
  /**
   * OWN READING of "belleğin geri dönmesi", for which 6.2 names no number: the memory in use after the quiet time,
   * against the memory in use after the warm-up, both after a clean-up by the runtime.
   */
  memoryReturn?: number;
  /** One record per valid write, right receipts, nothing kept of a refused one. */
  records?: true;
  /** Every mail left once at the provider and none is still waiting. */
  mailsOnce?: true;
  /** No more mails than the quota of the day, its places used, and every other mail still known to the queue. */
  quotaOfDay?: number;
  /** Not one mail reached the provider. */
  noMail?: true;
  /** Slow queries, waiting for a connection and the mail queue are in the report, each by itself. */
  separateTimes?: true;
};

/** What the visible answers must add up to; `accepted` counts different businesses, not requests. */
export type Expected = { accepted: number; refused: number };

export type Stage = { sessions: number; rampSeconds: number; holdSeconds: number };
export type Fault = "db-slow" | "db-away" | "submit-timeout" | "counter-away" | "mail-slow" | "mail-503" | "mail-limit";
/** Our own quota of the day in the scenario `quota-day` (YL-062): made up, and below what the scenario submits. */
export const QUOTA_OF_DAY = 20;
/**
 * `people`: different people, one message each. `products`: one person, one message per product. `clicks`: every body is
 * sent `each` times at once. `one-address`: different people behind one address.
 */
export type WritePlan = {
  kind: "contact" | "request"; shape: "people" | "products" | "clicks" | "one-address";
  /** `atOnce` submissions leave together, `perSecond` such groups a second. */
  count: number; each?: number; atOnce?: number; perSecond: number;
};
/** What must be seen while the fault lasts; otherwise the run shows a healthy site, not a failure. */
export type DuringFault = { accepted?: number; answersLost?: true; queryMs?: number; mailsAsked?: true; noneSent?: true; noneSpent?: true };
export type Scenario = {
  id: string;
  row: "Vitrin" | "Karma" | "İşlem kapasitesi" | "Arıza";
  start: string;
  steps: string;
  /** Extra settings of the site's process; the forms, the counter and the proof of work are always on. */
  settings?: Readonly<Record<string, string>>;
  /** The provider's month is used up before the first request. */
  quotaUsedUp?: true;
  /** Our own quota of the day is on (`QUOTA_OF_DAY`). */
  quotaOfDay?: true;
  /** Visitors who read, wait and read on. `shares` are people at the peak: ready pages, dynamic reads, writers. */
  visitors?: { stages: readonly Stage[]; quietSeconds: number; shares: { page: number; read: number; write: number } };
  /** This many dynamic reads at the same moment, `rounds` times. */
  readsAtOnce?: { count: number; rounds: number };
  writes?: readonly WritePlan[];
  /** The writers wait until everybody is there. */
  writesAfterSeconds?: number;
  fault?: Fault;
  during?: DuringFault;
  /** After the fault every unanswered or failed submission is sent again, unchanged, as a person would do. */
  sendAgain?: true;
  expected?: Expected;
  countedAfter: string;
  stop: string;
  limits: Limits;
};

const STOP = "free memory below 45 %, the site's process ends, or more than 5 % unwanted errors in 30 seconds (not while a fault is on)";
const COUNTED = "leads with their consent and note, data_requests with their verification mail: rows per submission by its made-up address, receipt against row; mails per queue id at the pretended provider";
const FAILURE_VISITORS = { stages: [{ sessions: 60, rampSeconds: 5, holdSeconds: 40 }], quietSeconds: 0, shares: { page: 60, read: 0, write: 0 } };
const FAILURE_WRITES = [
  { kind: "contact", shape: "people", count: 20, perSecond: 1 },
  { kind: "request", shape: "people", count: 10, perSecond: 0.5 },
] as const satisfies readonly WritePlan[];
const FAILURE_LIMITS = { legalAlwaysRight: true, records: true, mailsOnce: true } as const satisfies Limits;
const failure = (id: string, fault: Fault, during: DuringFault, start: string, steps: string): Scenario => ({
  id, row: "Arıza", fault, during, start, steps, visitors: FAILURE_VISITORS, writes: FAILURE_WRITES, sendAgain: true,
  expected: { accepted: 30, refused: 0 }, countedAfter: COUNTED, stop: STOP, limits: FAILURE_LIMITS,
});

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "showcase", row: "Vitrin",
    start: "empty tables, every page already built, one warm-up round over all addresses",
    steps: "50, 250, 1,000, then 1,100 visitors who read for 5 to 15 seconds between two pages; 15 minutes constant; 5 minutes quiet",
    visitors: {
      stages: [
        { sessions: 50, rampSeconds: 15, holdSeconds: 45 }, { sessions: 250, rampSeconds: 30, holdSeconds: 60 },
        { sessions: 1_000, rampSeconds: 60, holdSeconds: 60 }, { sessions: 1_100, rampSeconds: 15, holdSeconds: 900 },
      ],
      quietSeconds: 300, shares: { page: 1_100, read: 0, write: 0 },
    },
    countedAfter: "nothing is written: every table of the forms is still empty",
    stop: STOP,
    limits: { serverErrorShareBelow: 0.005, legalAlwaysRight: true, memoryReturn: 1.2, records: true },
  },
  {
    id: "mixed", row: "Karma",
    start: "as showcase; mail queue empty; a mail run every 10 seconds",
    steps: "1,100 people: 990 on ready pages, 88 on dynamic reads, 22 writers; 5 minutes constant. Five times, a minute apart, 22 submissions leave at the same moment (14 messages, 8 data requests), 110 of 110 people: more would pass the site's daily ceilings",
    visitors: {
      stages: [{ sessions: 1_100, rampSeconds: 60, holdSeconds: 300 }], quietSeconds: 0,
      shares: { page: 990, read: 88, write: 22 },
    },
    writes: [
      { kind: "contact", shape: "people", count: 70, atOnce: 14, perSecond: 1 / 60 },
      { kind: "request", shape: "people", count: 40, atOnce: 8, perSecond: 1 / 60 },
    ],
    writesAfterSeconds: 60, expected: { accepted: 110, refused: 0 }, countedAfter: COUNTED, stop: STOP,
    limits: {
      serverErrorShareBelow: 0.005, readP95Ms: 500, writeP95Ms: 1_000, legalAlwaysRight: true,
      records: true, mailsOnce: true, separateTimes: true,
    },
  },
  {
    id: "capacity", row: "İşlem kapasitesi",
    start: "empty tables; the site's own ceilings unchanged (contact messages: 120 a day, 3 an hour per address; data requests: 4 a day per address)",
    steps: "1,000 dynamic reads at the same moment, three times. Then writes: one person with 3 products (contact) and 2 (data request), 20 people with one product, 10 messages clicked 5 times at once, 117 more people. 30 of the 150 different messages are over the ceiling of 120",
    visitors: { stages: [{ sessions: 20, rampSeconds: 2, holdSeconds: 30 }], quietSeconds: 0, shares: { page: 20, read: 0, write: 0 } },
    readsAtOnce: { count: 1_000, rounds: 3 },
    writes: [
      { kind: "contact", shape: "products", count: 3, perSecond: 5 },
      { kind: "request", shape: "products", count: 2, perSecond: 5 },
      { kind: "contact", shape: "people", count: 20, perSecond: 5 },
      { kind: "contact", shape: "clicks", count: 10, each: 5, perSecond: 5 },
      { kind: "contact", shape: "people", count: 117, perSecond: 5 },
    ],
    expected: { accepted: 122, refused: 30 }, countedAfter: COUNTED, stop: STOP,
    limits: { serverErrorShareBelow: 0.005, legalAlwaysRight: true, records: true, separateTimes: true },
  },
  failure("db-slow", "db-slow", { queryMs: 60 }, "every packet to the database waits 60 ms", "writes and readers together; fault off; failed submissions again; mail runs until the queue is empty"),
  failure("db-away", "db-away", { accepted: 0 }, "the database refuses and cuts every connection", "as db-slow"),
  failure("submit-timeout", "submit-timeout", { accepted: 0, answersLost: true }, "the database takes the final COMMIT, its answer never arrives", "as db-slow: the row can exist although the person saw no receipt"),
  failure("counter-away", "counter-away", { accepted: 0 }, "the daily value of the request counter cannot be read", "as db-slow: the forms must close, not let everybody through"),
  failure("mail-slow", "mail-slow", { accepted: 30, mailsAsked: true }, "the provider answers after 3 seconds", "as db-slow, with mail runs during the fault"),
  failure("mail-503", "mail-503", { accepted: 30, mailsAsked: true, noneSent: true }, "the provider answers 503", "as mail-slow. With Google a 503 leaves open whether the mail was taken: a proof mail goes again by itself after a quarter of an hour, a held note is released by a person (mail-recovery.md); both are done here before the count, for mails left open during the fault only"),
  failure("mail-limit", "mail-limit", { accepted: 30, mailsAsked: true, noneSent: true, noneSpent: true }, "the provider says that its limit of the day is reached (Google 403, SendGrid 429)", "as mail-slow: nothing leaves, nothing is spent, everything leaves once afterwards"),
  {
    id: "quota-day", row: "Arıza", quotaOfDay: true,
    start: `our own quota of the day is on, ${QUOTA_OF_DAY} mails, counted in UTC; not in the last hour before midnight UTC`,
    steps: "20 contact messages and 30 data requests, more than the day has places: everybody is accepted; notes to us get at most 40 % of the day, their summary keeps its place, the rest waits for tomorrow",
    visitors: FAILURE_VISITORS,
    writes: [{ kind: "contact", shape: "people", count: 20, perSecond: 1 }, { kind: "request", shape: "people", count: 30, perSecond: 1.5 }],
    expected: { accepted: 50, refused: 0 }, countedAfter: `${COUNTED}; what waits is still in the queue`, stop: STOP,
    limits: { serverErrorShareBelow: 0.005, legalAlwaysRight: true, records: true, quotaOfDay: QUOTA_OF_DAY },
  },
  {
    id: "quota-used-up", row: "Arıza", quotaUsedUp: true,
    start: "the month's share of mails is used up; not on the last day of a month, when the wait is short enough to queue",
    steps: "20 contact messages and 10 data requests: a message is kept and reported later in the summary, a data request is refused because its mail could not leave",
    visitors: FAILURE_VISITORS, writes: FAILURE_WRITES,
    expected: { accepted: 20, refused: 10 }, countedAfter: `${COUNTED}; no mail left`, stop: STOP,
    limits: { legalAlwaysRight: true, records: true, noMail: true },
  },
  {
    id: "one-address", row: "Arıza",
    start: "empty tables",
    steps: "40 different messages from one address within 4 seconds: 3 an hour are let through, 37 get 429",
    visitors: FAILURE_VISITORS, writes: [{ kind: "contact", shape: "one-address", count: 40, perSecond: 10 }],
    expected: { accepted: 3, refused: 37 }, countedAfter: COUNTED, stop: STOP,
    limits: { serverErrorShareBelow: 0.005, legalAlwaysRight: true, records: true },
  },
];

export type Page = { path: string; locale: Locale; legal: boolean };
type Weighted<T> = readonly (readonly [T, number])[];

/** Share of page views in percent. An assumption: there is no measurement of real visitors to take it from. */
const PAGES: Weighted<{ path: string; legal: boolean }> = [
  [{ path: "/", legal: false }, 35],
  ...["lifeos", "ostinato", "braavolabs"].map((slug) => [{ path: `/projects/${slug}`, legal: false }, 8] as const),
  [{ path: "/projects", legal: false }, 6], [{ path: "/notes", legal: false }, 4], [{ path: "/why-yula", legal: false }, 4],
  [{ path: "/contact", legal: false }, 7], [{ path: "/support", legal: true }, 8], [{ path: "/privacy", legal: true }, 4],
  [{ path: "/privacy/lifeos", legal: true }, 3], [{ path: "/privacy/motion", legal: true }, 3], [{ path: "/terms", legal: true }, 2],
];
/** An assumption too: Turkish and English lead, the other twelve share the rest. */
const LOCALES: Weighted<Locale> = SUPPORTED_LOCALES.map((locale) => [locale, locale === "tr" ? 35 : locale === "en" ? 29 : 3] as const);
const DEVICES: Weighted<"phone" | "desktop"> = [["phone", 65], ["desktop", 35]];

/** `at` between 0 and 1 (a random number, or a fixed one in a test). */
export function pick<T>(list: Weighted<T>, at: number): T {
  const total = list.reduce((sum, [, weight]) => sum + weight, 0);
  let left = at * total;
  for (const [value, weight] of list) if ((left -= weight) < 0) return value;
  return list[list.length - 1][0];
}
export const pickLocale = (at: number) => pick(LOCALES, at);
export const pickDevice = (at: number) => pick(DEVICES, at);
export function pickPage(locale: Locale, at: number): Page {
  const { path, legal } = pick(PAGES, at);
  return { path: localePath(locale, path), locale, legal };
}
/** A named one of these pages; another name is a fault of the caller. */
export function pageOf(locale: Locale, wanted: string): Page {
  const found = PAGES.find(([{ path }]) => path === wanted);
  if (!found) throw new Error(`no such page of the visitors: ${wanted}`);
  return { path: localePath(locale, wanted), locale, legal: found[0].legal };
}
export const ALL_PAGES: readonly Page[] = SUPPORTED_LOCALES.flatMap((locale) =>
  PAGES.map(([{ path, legal }]) => ({ path: localePath(locale, path), locale, legal })));
