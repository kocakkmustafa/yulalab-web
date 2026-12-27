import type { ProcessLocale } from "@/i18n/process-locale";
import type { MailQuotaState } from "@/server/mail-admission";

/**
 * Types of the outbox consumer (WEB-069 slice 2: moved out of mail.ts
 * unchanged). Type imports only, so mail.ts and its helper modules can share them
 * without importing each other.
 */

/**
 * There is no receipt e-mail to a person who filled in the lead form
 * (WEB-059 P4, Orchestration decision): the address is typed into an anonymous
 * form and has not been verified, so mailing it would let anyone make us write
 * to a third party. Rows of the old `lead_receipt` type may still sit in the
 * table (the CHECK constraint and retention policy still list it; migrations
 * are not rewritten). Nothing here claims them, so they are never sent and
 * `purge_at` removes them.
 */
export type OutboxEventType = "lead_internal_route" | "data_request_verification";
/** The above, and the note about a verified data request (YL-063): our own text, no template at the provider. */
export type QueuedMailType = OutboxEventType | "data_request_staff_notice";

export interface MailMessage {
  outboxId: string;
  eventType: QueuedMailType;
  to: string;
  locale: ProcessLocale;
  /**
   * The stored page language (`data_requests.display_locale`), `null` when none was recorded or the mail goes to our own
   * inbox. Required, so that no place can forget it silently. Never part of the data for the provider's template.
   */
  displayLocale: string | null;
  /** Staff notice only: the row's send marker. The provider's events bring it back, so each one belongs to one send. */
  sendMark?: string;
  /** The queued payload: a receipt id and a route. Never a message body. */
  data: Record<string, unknown>;
}

export interface MailTransport {
  /**
   * Whether this transport can actually deliver. Read BEFORE any row is
   * claimed: an unconfigured provider must not consume the retry budget of
   * rows it never attempted, or a month of scheduled runs against a site
   * with no mail credentials would leave every row dead on the morning the
   * credentials arrive.
   */
  readonly configured: boolean;
  send(message: MailMessage, options?: { signal?: AbortSignal }): Promise<void>;
  /**
   * YL-061b: did the provider already accept this outbox id? Asked before every
   * one-row send (not the digest); must throw when it cannot tell. Absent
   * (the present provider): a row with an unknown outcome is held for an operator, or, for a
   * verification mail, sent again a limited number of times (YL-061c3).
   */
  reconcile?(outboxId: string, options?: { signal?: AbortSignal }): Promise<"accepted" | "not_accepted">;
}

/** The provider's final word about one accepted mail, whatever its own format is. `mark`: see `MailMessage.sendMark`. */
export type MailEvent = Readonly<{ outboxId: string; kind: "delivered" | "refused"; mark: string }>;

export interface DrainResult {
  /** YL-061b: another drain holds the consumer lease; this run did nothing. */
  busy: boolean;
  /** YL-061c1: an earlier run ended without releasing its lease; this one took it over after it expired. */
  leaseTakenOver: boolean;
  /** Rows the provider had already accepted (see `reconcile`): stamped, not sent again. */
  reconciled: number;
  /** Accepted by the provider and stamped. Not "arrived": Google never says that, SendGrid only for a staff notice. */
  delivered: number;
  /** Failed attempts whose retry counter was committed; see `uncertain`. */
  failed: number;
  /** A started send or provider acceptance could not be durably reconciled. */
  uncertain: number;
  /**
   * Rows whose send was started and whose outcome is unknown (YL-061c2): never sent again by
   * themselves, an operator decides (docs/operations/mail-recovery.md). `null`: not measured.
   */
  held: number | null;
  /**
   * Verification mails with an unknown outcome that are sent again by themselves (YL-061c3): not in
   * `held`, but part of `remaining`. Out of attempts they move to `held`. `null`: not measured.
   */
  retrying: number | null;
  /** Stopped before claiming more work to preserve the total time budget. */
  budgetExhausted: boolean;
  /** Not attempted, because the transport is not configured. */
  skipped: number;
  /** Summary mails of deferred lead notes sent in this run (0 or 1). */
  digests: number;
  /**
   * Lead notes waiting for the next summary (deferred; NOT counted in
   * `remaining`, they are not failures). `null` when it could not be measured.
   */
  deferred: number | null;
  /**
   * Data requests stored while the mail bucket was full and still waiting for
   * their verification mail ("ertelenmiş veri talebi"). They go out, before
   * any lead note, as soon as a place frees up; never dropped. `null` when it
   * could not be measured.
   */
  deferredRequests: number | null;
  /** Runs stopped by a provider 429/5xx: the row kept its retry budget. */
  transient: number;
  /** Such a failure hit a row already waiting TRANSIENT_STUCK_HOURS: several runs without progress. */
  transientStuck: boolean;
  /** Nobody to send to: the record this row belonged to is gone, or a data request was sent again (YL-092). */
  dropped: number;
  /** This consumer cannot address the message; see `resolveRecipient`. */
  blocked: number;
  /**
   * Deliverable rows still waiting when the run ended. `null` when the run
   * could not measure it — reporting 0 for "I do not know" is the failure
   * this whole file is about.
   *
   * Without it a run that hits DRAIN_BATCH_LIMIT returns the healthiest-looking
   * body possible — {delivered: 10, failed: 0} — while the queue grows
   * behind it and `purge_at` deletes the overflow, undelivered, at thirty
   * days. Same argument as the whole-backlog `blocked` count: a number
   * capped by the batch size reads as steady exactly while it gets worse.
   */
  remaining: number | null;
  /**
   * Rows that exhausted MAX_ATTEMPTS and will never be retried.
   *
   * Without it a permanently dead queue reports perfect health: `remaining`
   * carries the same `attempts < MAX_ATTEMPTS` filter as the claim query, so
   * it falls to zero at the exact moment failure becomes permanent. Two
   * people who will never receive their message, and every counter clean.
   *
   * Unambiguous only because a dropped row is now DELETED rather than
   * retired by spending its attempts — otherwise an honoured deletion would
   * be counted here as a delivery failure.
   */
  dead: number | null;
  /**
   * The run stopped early on an unexpected error. The counts above are what
   * DID happen and are reported rather than discarded — a job that
   * half-worked must not report success, and must not report zero either.
   */
  aborted: boolean;
  /**
   * YL-110: the run got no connection to the database in time (then `aborted` is true as well, so the answer is 503).
   * What it did not send still waits in the queue for the next run.
   */
  connectFailed: boolean;
  /**
   * Environment variables that are absent and are holding event types back.
   *
   * Returned rather than merely computed. `missingTemplates()` used to exist
   * "so an operator can see which one is missing" while its only caller was
   * `mailTransport()`, so nothing ever surfaced it: a queue would report
   * `blocked: N` with no way to learn why.
   */
  missingConfig: string[];
  /** YL-062, the provider's quota: only `active` holds mail back (docs/operations/mail-quotas.md). `null`: this run did not get to it. */
  quotaState: MailQuotaState | null;
  /**
   * Queue rows the quota holds back now: single mails (part of `remaining`) and, if a due summary finds no room, its rows
   * (`deferred` and the alert). Not a failure: no attempt is spent. `null`: nothing was held back, or not measured.
   */
  quotaWaiting: number | null;
  /** The quota itself has held one of them for more than two days: no day's quota explains that. */
  quotaStuck: boolean;
  /** YL-063: a note about a verified data request has waited longer than a day (docs/operations/staff-notice.md). */
  staffNoticeOverdue: boolean;
}
