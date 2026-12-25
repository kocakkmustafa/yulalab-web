#!/usr/bin/env node
/**
 * The founder reads a message or a confirmed data request he got a number for (docs/operations/desk-read.md).
 *
 *   node scripts/ops/desk.mjs <file of names> setup     once: the password into the keychain, a trial, an icon on the Desktop
 *   node scripts/ops/desk.mjs <file of names> open      what the icon does
 *   node scripts/ops/desk.mjs <file of names> remove    password and icon away
 *
 * <file of names> is the one of scripts/db/new-database.mjs; it holds no password. Reading writes no file, log or history and sends
 * nothing. It works only in a Terminal window, on its second screen, which keeps no scroll-back; that screen is wiped at every end,
 * after ten minutes without a key too. Only `setup` writes: one keychain entry (macOS itself asks for the password and
 * keeps it) and the icon, a file with three paths in it.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { faults } from "../db/new-database.mjs";
import { connectionOf, DeskError, inWords, openDesk } from "./desk-read.mjs";
import { closingPage, find, listPage, messagePage, requestPage, RESULTS, resultPage, width } from "./desk-words.mjs";

const SELF = fileURLToPath(import.meta.url);
const SERVICE = "Yula Lab gelenler (yalnız okuma)";
const ICON = "Yula Lab Gelenler.command";
const IDLE_MS = 10 * 60_000;
const PASSWORD = /^[A-Za-z0-9]{20,128}$/;
const NOT_NOTHING = "Bu, “bekleyen yok” demek DEĞİLDİR.";

const SMALLEST = { columns: 60, rows: 20 };
/** One screen after the other. Every page fits the window, so nothing ever scrolls; `write`, `size` and `keys` are the window's own. */
export function makeScreen({ write, size, keys, gone = () => {} }) {
  let wake = null;
  let repaint = () => {};
  let left = false;
  // While something is being read there is nothing to type, but Control-C always ends it.
  keys({ data: (text) => (wake ? wake(text) : text.includes("\x03") && gone()), resize: () => repaint() });
  const high = (text, columns) => Math.max(1, Math.ceil(width(text) / columns));
  const pagesOf = (lines, columns, room) => {
    const pages = [[]];
    let used = 0;
    for (const line of lines) {
      const text = typeof line === "string" ? line : line.raw;
      if (used + high(text, columns) > room && pages.at(-1).length) { pages.push([]); used = 0; }
      pages.at(-1).push(text);
      used += high(text, columns);
    }
    return pages;
  };
  return {
    open: () => write("\x1b[?1049h\x1b[2J\x1b[H"),
    /** Wipes both screens and what can be scrolled back to. */
    close() {
      if (left) return;
      left = true;
      write("\x1b[2J\x1b[3J\x1b[H\x1b[?1049l\x1b[2J\x1b[3J\x1b[H");
    },
    /** Shows a page and gives back what was typed; null: the person wants to go. */
    ask(lines, prompt, said = "") {
      return new Promise((resolve) => {
        let [page, typed, more] = [0, "", false];
        const paint = () => {
          const { columns, rows } = size();
          if (columns < SMALLEST.columns || rows < SMALLEST.rows) return write("\x1b[2J\x1b[3J\x1b[HPencere küçük: köşesinden çekip büyüt.");
          const below = 2 + (said ? high(said, columns) : 0) + high(`${" ".repeat(48)}${prompt}${typed}`, columns); // 48: the page number before it
          const pages = pagesOf(lines(Math.min(columns, 100)), columns, rows - below);
          page = Math.min(page, pages.length - 1);
          more = page < pages.length - 1;
          const place = pages.length > 1 ? `[sayfa ${page + 1}/${pages.length}${more ? ", devamı: Enter" : ""}${page ? ", önceki: g" : ""}] ` : "";
          write(`\x1b[2J\x1b[3J\x1b[H${pages[page].join("\r\n")}\r\n\r\n${said ? `${said}\r\n` : ""}${place}${prompt} ${typed}`);
        };
        const done = (value) => { wake = null; repaint = () => {}; resolve(value); };
        repaint = paint;
        wake = (text) => {
          if (text.startsWith("\x1b")) return; // an arrow or another special key
          for (const one of text) {
            if (one === "\x03" || one === "\x04") return done(null);
            if (one === "\r" || one === "\n") {
              const back = page > 0 && is(typed.trim(), "g");
              if (!back && (typed.trim() || !more)) return done(typed.trim());
              [page, typed, said] = [page + (back ? -1 : 1), "", ""];
              return paint();
            }
            if (one === "\x7f" || one === "\b") typed = [...typed].slice(0, -1).join("");
            else if (/[\p{L}\p{N}\p{Pd} ]/u.test(one) && typed.length < 80) typed += one;
          }
          said = "";
          paint();
        };
        paint();
      });
    },
  };
}

const is = (typed, ...words) => words.includes(typed.toLocaleLowerCase("tr"));
const leaves = (typed) => typed === null || is(typed, "ç", "c");

/** The whole visit. Ends when the person wants to go. */
export async function visit(screen, desk) {
  /** Shows a page until one of `words` is typed; null: go. Anything else stays on the page and says so. */
  async function choose(lines, prompt, ...words) {
    for (let said = ""; ; said = "Bunu anlamadım. Aşağıdaki seçeneklerden birini yaz.") {
      const typed = await screen.ask(lines, prompt, said);
      if (leaves(typed)) return null;
      if (is(typed, ...words)) return typed.toLocaleLowerCase("tr");
    }
  }
  const LIST = "b: listeye dön, ç: kapat >";
  /** null: go; otherwise what the list says above its prompt. */
  async function request(id) {
    const row = await desk.request(id);
    if (!row) return "Bu talep artık bekleyenler arasında değil.";
    for (;;) {
      const next = await choose(requestPage(row), `k: kaydı kapatma adımı, ${LIST}`, "k", "b");
      if (next !== "k") return next && "";
      for (;;) {
        const choice = await choose(resultPage(row), "1-4: sonucu seç, b: talebe dön, ç: kapat >", "1", "2", "3", "4", "b");
        if (choice === null) return null;
        if (choice === "b") break;
        const end = await choose(closingPage(row, RESULTS[row.request_type][Number(choice) - 1]), "b: sonucu yeniden seç, l: listeye dön, ç: kapat >", "b", "l");
        if (end !== "b") return end && "";
      }
    }
  }
  async function message(id) {
    const row = await desk.message(id);
    if (!row) return "Bu mesaj artık bekleyenler arasında değil.";
    return (await choose(messagePage(row), LIST, "b")) && "";
  }
  let said = "";
  for (;;) {
    const { entries, lines } = listPage(await desk.list());
    const typed = await screen.ask(lines, "Sıra ya da postadaki numara (y: yenile, ç: kapat) >", said);
    if (leaves(typed)) return;
    said = "";
    if (is(typed, "", "y")) continue;
    const found = find(typed, entries);
    if (typeof found === "string") said = found;
    else if (found.length > 1) said = `Bu numarayla ${found.length} mesaj var, sırasıyla aç: ${found.map((one) => entries.indexOf(one) + 1).join(", ")}`;
    else said = await (found[0].kind === "request" ? request : message)(found[0].id);
    if (said === null) return;
  }
}

/** macOS's own program for the keychain. The password stands in no argument: it asks for it itself, and hands it over in a pipe. */
const security = (args, stdio) => spawnSync("/usr/bin/security", args, { encoding: "utf8", stdio, env: { HOME: homedir(), PATH: "/usr/bin:/bin" } });
const entryOf = (it) => ["-a", `${it.desk_role} ${it.database} ${it.host}`, "-s", SERVICE];
export function passwordFrom({ status, stdout }) {
  if (status === 44) throw new DeskError("Okuma parolası bu Mac'in anahtar zincirinde yok. Önce kurulum yapılır.", "ZINCIR_YOK");
  if (status !== 0) throw new DeskError("Mac parolayı vermedi. Yeniden aç; Mac sorunca Mac'inin parolasını yaz ve “İzin Ver”e bas.", "ZINCIR_IZIN");
  const password = stdout.replace(/\n$/, "");
  if (!PASSWORD.test(password)) throw new DeskError("Kayıtlı parola beklenen biçimde değil (yalnız harf ve rakam, en az 20 işaret). Kurulumu bir kez daha yap.", "PAROLA");
  return password;
}
const passwordOf = (it) => passwordFrom(security(["find-generic-password", ...entryOf(it), "-w"], ["ignore", "pipe", "ignore"]));

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
/** Nothing of the window's own settings reaches the program: they could make it load, print or write something else. */
export const iconText = (node, script, names) => `#!/bin/sh
# Yula Lab: opens the waiting messages, reading only. Made by scripts/ops/desk.mjs; holds paths, no password.
ulimit -c 0
if [ ! -x ${quoted(node)} ] || [ ! -f ${quoted(script)} ] || [ ! -f ${quoted(names)} ]; then
  echo "Gelenler açılamadı: bir dosyanın yeri değişmiş. ${NOT_NOTHING} Bize haber ver."
  exit 1
fi
exec /usr/bin/env -i HOME="$HOME" TERM="$TERM" PATH=/usr/bin:/bin ${quoted(node)} ${quoted(script)} ${quoted(names)} open
`;
/** Homebrew's own folder of one version goes away with the next update; the link beside it stays. */
export function steadyNode(node, there = existsSync) {
  const link = node.replace(/\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/, "/opt/$1/bin/node");
  return there(link) ? link : node;
}
const icon = () => path.join(homedir(), "Desktop", ICON);

async function pgClient() {
  for (const key of Object.keys(process.env)) if (key.startsWith("PG")) delete process.env[key]; // Only the file of names counts.
  try {
    return (await import("pg")).default.Client;
  } catch {
    throw new DeskError("Programın bir parçası kurulu değil. Bize haber ver.", "KURULUM");
  }
}

const sentence = (error) => {
  const { message, code } = inWords(error);
  return `${message}\n${NOT_NOTHING}${code ? `\n(Bize söyleyeceğin kod: ${code})` : ""}`;
};

async function open(it) {
  const Client = await pgClient();
  console.log("Mac şimdi parola sorar: Mac'inin parolasını yaz, “İzin Ver”e bas. “Her Zaman İzin Ver”e basma.");
  const desk = await openDesk(Client, it, passwordOf(it));
  const write = (text) => { try { writeSync(1, text); } catch { /* The window is gone. */ } };
  let screen;
  const leave = (code, last = "Kapandı, ekranda bir şey kalmadı. Bu pencereyi kapatabilirsin.") => {
    screen?.close();
    try { process.stdin.setRawMode(false); } catch { /* The window is gone. */ }
    write(`${last}\n`);
    process.exit(code);
  };
  const failed = (error) => leave(1, sentence(error));
  process.on("uncaughtException", failed).on("unhandledRejection", failed);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) process.on(signal, () => leave(0));
  let idle;
  const awake = () => { clearTimeout(idle); idle = setTimeout(() => leave(0, "On dakika bir şey yazılmadı, kapandı. Yeniden açabilirsin."), IDLE_MS); };
  screen = makeScreen({
    write, gone: () => leave(0), size: () => ({ columns: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    keys: ({ data, resize }) => {
      process.stdin.setRawMode(true).setEncoding("utf8");
      process.stdin.on("data", awake).on("data", data).on("end", () => leave(0)).on("error", () => leave(0));
      process.stdout.on("resize", resize).on("error", () => leave(0));
    },
  });
  awake();
  screen.open();
  try {
    await visit(screen, desk);
  } catch (error) {
    failed(error);
  }
  leave(0);
}

async function setup(it, names) {
  const Client = await pgClient();
  connectionOf(it, ""); // reads the certificate file before anything is asked
  console.log(["", "KURULUM (bir kez)", "", "1. Mac şimdi iki kez parola ister: “password data for new item”, sonra “retype password”.",
    "   İkisinde de veritabanının OKUMA parolasını parola kasandan yapıştır, Enter'a bas. Yazarken görünmez.", ""].join("\n"));
  security(["delete-generic-password", ...entryOf(it)], "ignore");
  // -T "": no program gets it without macOS asking the person. -w at the end, without a value: macOS asks for the password itself.
  if (security(["add-generic-password", ...entryOf(it), "-T", "", "-w"], "inherit").status !== 0) {
    throw new DeskError("Parola kaydedilmedi. Kurulumu yeniden başlat.", "ZINCIR");
  }
  console.log("\n2. Mac şimdi bir pencere açar: Mac'inin kendi parolasını yaz ve “İzin Ver”e bas. “Her Zaman İzin Ver”e basma.\n");
  const desk = await openDesk(Client, it, passwordOf(it));
  try {
    const { requests, messages } = await desk.list();
    writeFileSync(icon(), iconText(steadyNode(process.execPath), SELF, names), { mode: 0o700 });
    chmodSync(icon(), 0o700);
    console.log(`KURULDU. Bekleyen mesaj: ${messages.length}, bekleyen veri talebi: ${requests.length}.\nMasaüstünde “${ICON.replace(".command", "")}” simgesi var: ona çift tıkla.`);
  } finally {
    await desk.close();
  }
}

function remove(it) {
  security(["delete-generic-password", ...entryOf(it)], "ignore");
  rmSync(icon(), { force: true });
  if (security(["find-generic-password", ...entryOf(it)], "ignore").status !== 44) throw new DeskError("Parola anahtar zincirinden silinemedi. Bize haber ver.", "ZINCIR");
  console.log("Parola bu Mac'ten silindi, simge kaldırıldı.");
}

async function main([where, step, ...rest]) {
  const refuse = (text) => { console.error(text); return 2; };
  if (!where || !["setup", "open", "remove"].includes(step) || rest.length) return refuse("usage: node scripts/ops/desk.mjs <file of names> setup | open | remove");
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) return refuse("Yalnız bir Terminal penceresinde çalışır; çıktısı bir dosyaya ya da başka bir programa verilmez.");
  const set = ["NODE_OPTIONS", "NODE_DEBUG", "NODE_EXTRA_CA_CERTS"].filter((name) => process.env[name]); // they could load, print or trust something else
  if (set.length) return refuse(`Bu pencerede bir ayar açık, bu yüzden başlamadı: unset ${set.join(" ")}`);
  let it, names;
  try {
    names = realpathSync(where);
    it = JSON.parse(readFileSync(names, "utf8"));
  } catch {
    return refuse(`Adların dosyası bulunamadı ya da okunamadı. Bize haber ver.\n${NOT_NOTHING}`);
  }
  if (faults(it).length) return refuse(`Adların dosyasında bir yanlış var. Bize haber ver.\n${NOT_NOTHING}`);
  try {
    if (step === "open") await open(it);
    else if (step === "setup") await setup(it, names);
    else remove(it);
    return 0;
  } catch (error) {
    console.error(sentence(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
