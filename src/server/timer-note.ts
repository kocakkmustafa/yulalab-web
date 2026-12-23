import { formatDate } from "@/lib/locale-format";

/**
 * The mail to our own inbox when GitHub's timers stand still (YL-030, YL-055; docs/operations/job-alarms.md). Our own
 * text with either sender. It names no person: every value is one of the words below or a time.
 */

/**
 * `startsOn`: the day from which GitHub starts the workflow by itself, `null` while it has no active `cron:` line. It
 * changes in the same commit as that line; tests/timer-watch.test.ts holds the two together.
 */
export const WATCHED_TIMERS = Object.freeze({
  heartbeat: {
    file: "job-heartbeat.yml", startsOn: "2026-12-17T00:00:00Z" as string | null, workflow: "Scheduled job heartbeat",
    short: "zamanlı işlerin nöbetçisi", task: "Bu iş sitenin öteki zamanlı işlerini izler. O durunca bir arıza sessiz kalabilir.",
  },
  backupWatch: {
    file: "backup-age.yml", startsOn: null as string | null, workflow: "Age of the newest backup copy",
    short: "yedeklerin nöbetçisi", task: "Bu iş en yeni yedeğin yaşına bakar. O durunca yedeklerin kesildiği fark edilmeyebilir.",
  },
});
export type TimerName = keyof typeof WATCHED_TIMERS;
export const TIMER_NAMES = Object.freeze(Object.keys(WATCHED_TIMERS) as TimerName[]);

export type TimerTrouble = "stopped" | "no_answer";
/** What the queue holds. `timer` marks the row: a note about a message never has that key. */
export type TimerNote = Readonly<{ timer: TimerName; trouble: TimerTrouble; lastRun: string | null; checked: string }>;

export const isTimerNote = (data: Readonly<Record<string, unknown>>): boolean => Object.hasOwn(data, "timer");

/** The one form of a time that GitHub writes. */
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export function utcTime(value: unknown): Date | null {
  if (typeof value !== "string" || !UTC_TIME.test(value)) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time;
}

const local = (time: Date) =>
  `${formatDate(time, "tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "long", timeStyle: "short" })} (İstanbul)`;

export function renderTimerNote(data: Readonly<Record<string, unknown>>): { subject: string; text: string } {
  const { timer, trouble, lastRun } = data;
  const known = TIMER_NAMES.find((name) => name === timer);
  const last = utcTime(lastRun);
  const checked = utcTime(data.checked);
  if (!known || (trouble !== "stopped" && trouble !== "no_answer") || (lastRun !== null && !last) || !checked) {
    throw new Error("timer note data is invalid");
  }
  const { workflow, short, task } = WATCHED_TIMERS[known];
  // The mail may leave later than it was queued, so it says when this was true.
  const look = `Baktığımız an: ${local(checked)}`;
  const open = `GitHub'da site deposunu aç, Actions listesinde "${workflow}" adlı işi seç.`;
  const words = trouble === "stopped"
    ? {
        subject: `GitHub zamanlayıcısı durdu: ${short}`,
        lines: [
          `GitHub "${workflow}" adlı işi artık kendiliğinden başlatmıyor. ${task}`,
          `Son zamanlı çalışma: ${last ? local(last) : "bulunamadı"}\n${look}`,
          `Ne yapmalı: ${open} "Enable workflow" düğmesi varsa ona bas. Düğme yoksa bu postayı bir oturuma göster.`,
          "Elle başlatılan çalışma sayılmaz. İş kendiliğinden yeniden başlayana kadar bu posta günde en çok bir kez gelir.",
        ],
      }
    : {
        subject: `GitHub'dan yanıt alınamıyor: ${short}`,
        lines: [
          `En az üç gündür "${workflow}" adlı işin son çalışması okunamıyor. İş çalışıyor da olabilir, durmuş da olabilir. ${task}`,
          look,
          `Ne yapmalı: ${open} En son "Scheduled" yazan çalışma bir günden yeniyse iş çalışıyordur; bozuk olan bizim sorumuzdur. İki durumda da bu postayı bir oturuma göster.`,
          "Yanıt gelmediği sürece bu posta üç günde bir gelir.",
        ],
      };
  return { subject: words.subject, text: [...words.lines, "Yula Lab"].join("\n\n") + "\n" };
}
