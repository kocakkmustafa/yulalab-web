import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { turkishAddresses, withLanguageLine } from "../scripts/cloudflare-turkish-address.mjs";
import { READY_DIR, TURKISH_STATIC_PAGES } from "../scripts/cloudflare-turkish-pages.mjs";
import { WRAPPED_WORKER } from "../scripts/cloudflare-answer-rules.mjs";
import { writeSampleServer } from "../scripts/cloudflare-late-server.mjs";
import { STATIC_ANSWERS } from "../scripts/cloudflare-static-answers.mjs";
import { buildProduction, buildRecord, NOT_ON_MAIN, PROFILES, RECORD } from "../scripts/cloudflare-profile.mjs";
import { makePrivatePages, PRIVATE_CALL, writePrivatePages } from "../scripts/cloudflare-private-pages.mjs";
import { checkList, checkSignature, checkSigners, makeList, PURPOSE, readList, SIGNER, SIGNERS } from "../scripts/ops/release-list.mjs";
import { writeUnknownBuild } from "./helpers/unknown-pages";

/* YL-084: the file list of an output, the check against it, and the signature over it. Every key here is made up and thrown away. */

const root = path.resolve(import.meta.dirname, "..");
const PRIVATE = await makePrivatePages(SUPPORTED_LOCALES);
let dir: string;
let head: string;
const git = (...args: string[]) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) as NodeJS.ProcessEnv;
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8", env }).trim();
};
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const NEXT = ".open-next/server-functions/default/.next";
const TR = "cache/b1/route-cache/APP_PAGE/h1/$/tr.cache";
const ROBOTS = "cache/b1/route-cache/APP_ROUTE/h2/$/robots.txt.cache";

/** A clean checkout of main with a finished output that the production guard lets through. */
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "yl084-list-"));
  git("init", "-q", "-b", "main");
  copyFileSync(path.join(root, PROFILES.production.file), path.join(dir, PROFILES.production.file));
  write(".gitignore", ".open-next/\n/node_modules/\n");
  write("pnpm-lock.yaml", "next: 2\n");
  write("node_modules/.pnpm/lock.yaml", "next: 2\n");
  git("add", ".");
  git("commit", "-q", "-m", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  head = git("rev-parse", "HEAD");
  write(`${NEXT}/BUILD_ID`, "b1");
  write(`${NEXT}/required-server-files.json`, JSON.stringify({ config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", YULA_BUILD_SHA: head } } }));
  write(`${NEXT}/routes-manifest.json`, JSON.stringify({ headers: [{ source: "/:path*", headers: [{ key: "X-A", value: "1" }] }] }));
  write(".open-next/assets/_headers", `/*\n  X-A: 1\n${STATIC_ANSWERS.map((url) => `${url}\n  Content-Type: x\n`).join("")}`);
  write(".open-next/assets/en.html", "<html></html>");
  for (const url of Object.keys(TURKISH_STATIC_PAGES)) write(`.open-next/assets/${READY_DIR}${url}.html`, "<html></html>");
  write(`.open-next/${TR}`, JSON.stringify({ html: "<html></html>" }));
  const legal = "<html><body></body></html>"; // YL-039: the page of the Worker and the file made from it
  for (const [i, url] of turkishAddresses().entries()) {
    write(`.open-next/cache/b1/route-cache/APP_PAGE/l${i}/$/tr${url}.cache`, JSON.stringify({ html: legal }));
    write(`.open-next/assets${url}.html`, withLanguageLine(legal, url));
  }
  const robots = "User-Agent: *\nAllow: /\nSitemap: https://yulalab.com/sitemap.xml\n";
  write(`.open-next/${ROBOTS}`, JSON.stringify({ body: robots }));
  for (const url of STATIC_ANSWERS) write(`.open-next/assets${url}`, url === "/robots.txt" ? robots : "x");
  write(".open-next/worker.js", `${WRAPPED_WORKER}\n{ "X-A": "1" }\n${PRIVATE_CALL}\n`);
  writePrivatePages(path.join(dir, ".open-next"), path.join(dir, ".open-next/assets"), PRIVATE, SUPPORTED_LOCALES);
  write(".open-next/site-worker.js", "export default {};\n");
  writeSampleServer(dir);
  writeUnknownBuild(path.join(dir, ".open-next"), "<html><head><title>x</title></head><body></body></html>");
  write(".open-next/answer-rules.mjs", readFileSync(path.join(root, "scripts/cloudflare-answer-rules.mjs"), "utf8"));
  write(".open-next/cloudflare/next-env.mjs", "export const production = {};\n");
  symlinkSync("worker.js", path.join(dir, ".open-next/link"));
  write(RECORD, buildRecord(dir, head));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const made = (options?: { rehearsal?: boolean }) => {
  const { text, problems } = makeList(dir, options);
  expect(problems).toEqual([]);
  return text!;
};
const check = (text: string, options = {}) => checkList(dir, text, { commit: head, ...options });

describe("the list", () => {
  it("holds every file and link, commit, build, profile and lockfile, and the same output gives the same text", () => {
    const list = readList(made())!;
    expect(list).toMatchObject({ rehearsal: false, commit: head, build: "b1", links: { link: "worker.js" } });
    expect(Object.keys(list.files)).toEqual(expect.arrayContaining(["worker.js", TR, ROBOTS, "build-record.json", "assets/en.html"]));
    expect(made()).toBe(made());
    expect(check(made())).toEqual([]);
  });

  it("shows each missing, additional and changed file by name, and nothing else", () => {
    const text = made();
    write(".open-next/assets/en.html", "<html>!</html>");
    write(".open-next/assets/.hidden", "x");
    unlinkSync(path.join(dir, ".open-next/site-worker.js"));
    unlinkSync(path.join(dir, ".open-next/link"));
    symlinkSync("answer-rules.mjs", path.join(dir, ".open-next/link"));
    expect(check(text).sort()).toEqual(["changed: assets/en.html", "changed: link", "extra: assets/.hidden", "missing: site-worker.js"]);
  });

  it("a file that became a link to the same bytes is a difference", () => {
    const text = made();
    cpSync(path.join(dir, ".open-next/worker.js"), path.join(dir, ".open-next/assets/en.html"));
    const again = made();
    unlinkSync(path.join(dir, ".open-next/assets/en.html"));
    symlinkSync("../worker.js", path.join(dir, ".open-next/assets/en.html"));
    expect(check(again)).toEqual(["missing: assets/en.html", "extra: assets/en.html"]);
    expect(check(text)).toHaveLength(2);
  });

  it("accepts the second copy of the page cache that the deploy command makes, only when it is complete and unchanged", () => {
    const text = made();
    const second = path.join(dir, ".open-next/assets/cdn-cgi/_next_cache");
    cpSync(path.join(dir, ".open-next/cache"), second, { recursive: true });
    expect(check(text)).toEqual([]);
    expect(makeList(dir).problems).toEqual([expect.stringMatching(/deploy command has already changed/)]);
    writeFileSync(path.join(second, TR.slice(6)), "{}");
    writeFileSync(path.join(second, "more"), "x");
    unlinkSync(path.join(second, ROBOTS.slice(6)));
    expect(check(text).sort()).toEqual([`changed: assets/cdn-cgi/_next_cache/${TR.slice(6)}`, "extra: assets/cdn-cgi/_next_cache/more", `missing: assets/cdn-cgi/_next_cache/${ROBOTS.slice(6)}`]);
  });

  it("belongs to one commit, one profile and one lockfile", () => {
    const text = made();
    expect(checkList(dir, text, { commit: "b".repeat(40) })).toHaveLength(2);
    write("pnpm-lock.yaml", "next: 3\n");
    write("wrangler.production.jsonc", `${readFileSync(path.join(dir, "wrangler.production.jsonc"), "utf8")}\n`);
    expect(check(text)).toEqual(expect.arrayContaining(["source: the checkout is not clean", expect.stringMatching(/list: wrangler\.production\.jsonc/), expect.stringMatching(/list: pnpm-lock\.yaml/)]));
  });

  it("is refused when it was edited: a path twice, a line more, another form, no file at all", () => {
    const text = made();
    const list = JSON.parse(text);
    const say = (l: unknown) => `${JSON.stringify(l, null, 1)}\n`;
    expect(readList(say(list))).not.toBeNull();
    for (const bad of [text.trimEnd(), `${text}\n`, text.replace('"files": {', '"files": {\n  "worker.js": {},'), say({ ...list, note: 1 }), say({ ...list, files: {} }),
      say({ ...list, commit: "main" }), say({ ...list, files: { a: { size: 1, sha256: "x" } } }), say({ ...list, links: null }), "[]", "null", ""]) {
      expect(check(bad), bad.slice(0, 60)).toEqual(["list: not a list of this tool, or changed by hand"]);
    }
  });

  it("is not made from an output that build-production did not make from this commit", () => {
    unlinkSync(path.join(dir, RECORD));
    expect(makeList(dir)).toEqual({ text: null, problems: [expect.stringMatching(/no record of its settings/)] });
    rmSync(path.join(dir, ".open-next"), { recursive: true });
    expect(makeList(dir).text).toBeNull();
  });

  it("off main only as a rehearsal, and a rehearsal is never taken for the candidate", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(makeList(dir)).toEqual({ text: null, problems: [NOT_ON_MAIN] });
    const text = made({ rehearsal: true });
    expect(check(text, { rehearsal: true })).toEqual([]);
    expect(check(text)).toEqual([NOT_ON_MAIN, "list: made as a rehearsal, not for the candidate"]);
  });
});

describe("the signature", () => {
  const keygen = (...args: string[]) => {
    const r = spawnSync("ssh-keygen", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const line = (key: string, purpose = PURPOSE) => `${SIGNER} namespaces="${purpose}" ${readFileSync(path.join(dir, `${key}.pub`), "utf8").split(" ").slice(0, 2).join(" ").trim()}\n`;
  const sign = (text: string, key: string, purpose = PURPOSE) => {
    rmSync(path.join(dir, "l.json.sig"), { force: true });
    write("l.json", text);
    chmodSync(path.join(dir, key), 0o600);
    keygen("-q", "-Y", "sign", "-f", key, "-n", purpose, "l.json");
    return path.join(dir, "l.json.sig");
  };
  let signers: string;
  beforeEach(() => {
    for (const key of ["good", "other"]) keygen("-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key);
    signers = path.join(dir, "signers.txt");
    writeFileSync(signers, `# comment\n${line("good")}`);
  });
  const REFUSED = ["signature: not made with the named key over exactly this list"];

  it("of the named key over exactly this list is good", () => {
    expect(checkSignature("the list\n", sign("the list\n", "good"), signers)).toEqual([]);
  });

  it("is refused over a changed list, by another key, for another purpose, or when it is no signature", () => {
    expect(checkSignature("the list \n", sign("the list\n", "good"), signers)).toEqual(REFUSED);
    expect(checkSignature("the list\n", sign("the list\n", "other"), signers)).toEqual(REFUSED);
    expect(checkSignature("the list\n", sign("the list\n", "good", "file"), signers)).toEqual(REFUSED);
    write("l.json.sig", "x");
    expect(checkSignature("the list\n", path.join(dir, "l.json.sig"), signers)).toEqual(REFUSED);
    expect(checkSignature("the list\n", path.join(dir, "none.sig"), signers)).toEqual(["signature: the file is missing"]);
  });

  it("is read by the system's own tool: a program of that name in PATH does not answer", () => {
    write("bin/ssh-keygen", "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(dir, "bin/ssh-keygen"), 0o755);
    write("l.json.sig", "x");
    vi.stubEnv("PATH", `${path.join(dir, "bin")}:${process.env.PATH}`);
    expect(spawnSync("ssh-keygen", ["-Y", "verify"]).status).toBe(0); // the stand-in is really found first
    expect(checkSignature("the list\n", path.join(dir, "l.json.sig"), signers)).toEqual(REFUSED);
  });

  it("counts for one key in one form only", () => {
    const signature = sign("the list\n", "good");
    for (const text of [line("good") + line("other"), line("good", "file"), line("good").replace(` namespaces="${PURPOSE}"`, ""), line("good").replace(SIGNER, "*"), `${line("good").trim()} someone@example.test\n`]) {
      writeFileSync(signers, text);
      expect(checkSignature("the list\n", signature, signers), text).toEqual([expect.stringMatching(/one line in the known form/)]);
    }
  });

  // The private half is with the founder alone: that a list signed with it passes can only be seen on the day. Here: nobody else's does.
  it("the committed file names exactly one key, the system's tool reads it, and whatever is not signed with it is refused", () => {
    const committed = path.join(root, SIGNERS);
    const text = readFileSync(committed, "utf8");
    expect(text).not.toMatch(/PRIVATE KEY|@(?!openssh\.com)/);
    const keys = text.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(keys).toHaveLength(1);
    expect(checkSigners(committed)).toEqual([]);

    writeFileSync(path.join(dir, "named.pub"), `${keys[0].split(" ").slice(2).join(" ")}\n`);
    const read = spawnSync("/usr/bin/ssh-keygen", ["-l", "-f", "named.pub"], { cwd: dir, encoding: "utf8" });
    expect([read.status, read.stderr, read.stdout]).toEqual([0, "", expect.stringMatching(/^256 SHA256:\S+ .*\(ED25519\)\n$/)]);
    const found = spawnSync("/usr/bin/ssh-keygen", ["-Y", "match-principals", "-I", SIGNER, "-f", committed], { encoding: "utf8" });
    expect([found.status, found.stderr, found.stdout]).toEqual([0, "", `${SIGNER}\n`]);

    expect(checkSignature("the list\n", path.join(dir, "none.sig"), committed)).toEqual(["signature: the file is missing"]);
    expect(checkSignature("the list\n", sign("the list\n", "other"), committed)).toEqual(REFUSED);
    expect(checkSignature("the list\n", sign("the list\n", "other", "file"), committed)).toEqual(REFUSED);
    expect(checkSignature("the list \n", sign("the list\n", "other"), committed)).toEqual(REFUSED);
  });

  it("a file that names no key refuses every signature", () => {
    writeFileSync(signers, "# comment\n");
    expect(checkSignature("the list\n", sign("the list\n", "good"), signers)).toEqual(["signature: no key is named yet, so nobody can have signed"]);
  });

  it("through the command: signed is exit 0, a wrong signature or a rehearsal is not", () => {
    // The tool reads the checkout it lies in, so it is put into the made-up one, together with the made-up key.
    for (const f of ["scripts/cloudflare-profile.mjs", "scripts/cloudflare-answer-rules.mjs", "scripts/cloudflare-late-server.mjs", "scripts/cloudflare-static-answers.mjs", "scripts/cloudflare-turkish-address.mjs", "scripts/cloudflare-turkish-pages.mjs", "scripts/cloudflare-private-pages.mjs", "scripts/cloudflare-private-answer.mjs", "scripts/cloudflare-unknown-address.mjs", "scripts/cloudflare-unknown-answer.mjs", "src/i18n/locales.ts", "src/data/motion-consent-config.ts", "scripts/ops/release-list.mjs", "scripts/ops/output-files.mjs"]) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      copyFileSync(path.join(root, f), path.join(dir, f));
    }
    // The guard compares the ready not-found pages, and their words come from the texts of the site.
    cpSync(path.join(root, "messages"), path.join(dir, "messages"), { recursive: true });
    rmSync(path.join(dir, "node_modules"), { recursive: true });
    symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
    copyFileSync(path.join(root, "pnpm-lock.yaml"), path.join(dir, "pnpm-lock.yaml"));
    write(SIGNERS, line("good"));
    write(".gitignore", ".open-next/\n/node_modules\n/good*\n/other*\n/l.json*\n/signers.txt\n");
    git("add", ".");
    git("commit", "-q", "-m", "tool");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    head = git("rev-parse", "HEAD");
    write(`${NEXT}/required-server-files.json`, JSON.stringify({ config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", YULA_BUILD_SHA: head } } }));
    write(RECORD, buildRecord(dir, head));
    // The line above a Turkish file is a function as text. vitest rewrites that text, so plain Node writes the files here, as in a real build.
    const again = `import { readdirSync, readFileSync, writeFileSync } from "node:fs";
      import { turkishAddresses, withLanguageLine } from "./scripts/cloudflare-turkish-address.mjs";
      const cache = ".open-next/cache/b1/route-cache/APP_PAGE/";
      const all = readdirSync(cache, { recursive: true });
      for (const url of turkishAddresses()) {
        const entry = all.find((f) => f.endsWith("/$/tr" + url + ".cache"));
        writeFileSync(".open-next/assets" + url + ".html", withLanguageLine(JSON.parse(readFileSync(cache + entry, "utf8")).html, url));
      }`;
    execFileSync(process.execPath, ["--input-type=module", "-e", again], { cwd: dir });
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dir, "scripts/ops/release-list.mjs"), ...args], { encoding: "utf8" });
    const outside = mkdtempSync(path.join(tmpdir(), "yl084-out-"));
    try {
      const file = path.join(outside, "release.json");
      expect(run("make", path.join(dir, "release.json")).status).toBe(1);
      expect(existsSync(path.join(dir, "release.json"))).toBe(false);
      const first = run("make", file);
      expect(first.stdout + first.stderr).toMatch(/^LIST WRITTEN · \d+ files, 1 links/);
      expect(run("make", file).status).toBe(1); // never written over
      const signature = sign(readFileSync(file, "utf8"), "good");
      const ask = ["check", file, "--expect-sha", head];
      expect(run(...ask, "--signature", signature)).toMatchObject({ status: 0, stdout: expect.stringMatching(/^SAME AND SIGNED/) });
      expect(run(...ask, "--unsigned")).toMatchObject({ status: 0, stdout: expect.stringMatching(/^SAME, NOT SIGNED: this is no go/) });
      expect(run(...ask, "--signature", sign(readFileSync(file, "utf8"), "other"))).toMatchObject({ status: 1, stdout: expect.stringMatching(/^RED \(1\)/) });
      expect(run(...ask).status).toBe(2);
      expect(run(...ask, "--signature", signature, "--rehearsal").status).toBe(2);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  }, 60_000);
});

describe("a copy to compare (buildProduction with copy)", () => {
  // `pnpm` is a stand-in that fails at once: reaching it means that no question before the build refused.
  const REACHED = ["build: pnpm exec opennextjs-cloudflare build failed"];
  beforeEach(() => {
    write("node_modules/bin/pnpm", "#!/bin/sh\n[ -z \"$CI\" ] && exit 1\nexit 1\n");
    chmodSync(path.join(dir, "node_modules/bin/pnpm"), 0o755);
    vi.stubEnv("PATH", `${path.join(dir, "node_modules/bin")}:${process.env.PATH}`);
    vi.stubEnv("GITHUB_ACTIONS", "");
    vi.stubEnv("CI", "true");
  });

  it("may be made in an automatic job and off main; the build for a deploy may not", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(buildProduction(dir)).toEqual([expect.stringMatching(/CI is set; production is never deployed/), NOT_ON_MAIN]);
    expect(buildProduction(dir, { copy: true })).toEqual(REACHED);
  });

  it("keeps every other question", () => {
    vi.stubEnv("CLOUDFLARE_ENV", "x");
    write("new.txt", "x");
    expect(buildProduction(dir, { copy: true })).toEqual([expect.stringMatching(/CLOUDFLARE_ENV/), "source: the checkout is not clean"]);
  });
});
