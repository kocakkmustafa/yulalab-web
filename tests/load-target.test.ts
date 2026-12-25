import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDriver } from "../scripts/ops/load/driver";
import { refuseSettingsFiles, startSite, walled } from "../scripts/ops/load/stand";
import { allowedTarget, ForbiddenTargetError, inspectorSocket, TEST_TARGETS, trialAddress } from "../scripts/ops/load/target";

/** YL-076: the load tool can only ever reach this computer. No request leaves the machine in this file. */
const FOLDER = path.resolve(import.meta.dirname, "../scripts/ops/load");
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

describe("target", () => {
  it.each([
    "https://yulalab.com", "https://www.yulalab.com", "https://links.yulalab.com", "https://YULALAB.com.", "http://yulalab.com:8080",
    "https://yulalab.netlify.app", "https://api.sendgrid.com", "https://db.example.supabase.co", "https://api.cloudflare.com",
    "https://preview.example.workers.dev", "https://test.example.com", "http://192.168.1.10:3000", "http://10.0.0.1:3000", "http://0.0.0.0:3000",
    "http://localhost.yulalab.com:3000", "http://127.0.0.1.example.com:3000", "http://localhost@yulalab.com:3000", "http://yulalab.com@localhost:3000",
    "http://[::ffff:8.8.8.8]:3000", "https://localhost:3000", "http://localhost", "http://localhost:80", "http://localhost:3000/tr", "http://localhost:3000/?a=1",
    "file:///etc/hosts", "localhost:3000", "//yulalab.com", "",
  ])("refuses %j, also in the driver", (address) => {
    expect(() => allowedTarget(address)).toThrow(ForbiddenTargetError);
    expect(() => createDriver(address, { run: "test1" })).toThrow(ForbiddenTargetError);
  });

  it("accepts this computer with an own port and never looks a name up for it", () => {
    expect(allowedTarget("http://localhost:3000").origin).toBe("http://127.0.0.1:3000");
    expect(allowedTarget("http://127.0.0.1:3000").origin).toBe("http://127.0.0.1:3000");
    expect(allowedTarget("http://[::1]:3000").origin).toBe("http://[::1]:3000");
  });

  it("accepts a test address only by its exact name, with https, and never our site or a provider even when named", () => {
    const named = ["load.example.test", "yulalab.com", "preview.yulalab.com", "api.sendgrid.com"];
    expect(allowedTarget("https://load.example.test", named).origin).toBe("https://load.example.test");
    for (const address of ["http://load.example.test", "https://a.load.example.test", "https://yulalab.com", "https://preview.yulalab.com", "https://api.sendgrid.com"]) {
      expect(() => allowedTarget(address, named)).toThrow(ForbiddenTargetError);
    }
    expect(TEST_TARGETS).toEqual([]);
  });

  const TRIAL = "yulalab-web-load.somebody.workers.dev";
  /** The site, its preview and the Links page, each under every name it has, and single versions of a Worker. */
  const OURS = [
    "yulalab.com", "www.yulalab.com", "links.yulalab.com", "yulalab.netlify.app", "yulalab-web.somebody.workers.dev", "yulalab-web-preview.somebody.workers.dev",
    "yulalab-links.somebody.workers.dev", "abc123-yulalab-web-load.somebody.workers.dev", "abc123-yulalab-web-preview.somebody.workers.dev",
    "yulalab-web-load-2.somebody.workers.dev", "a.yulalab-web-load.somebody.workers.dev", "yulalab-web-load.workers.dev", "yulalab-web-load.a.somebody.workers.dev",
    "yulalab-web-load.somebody.workers.dev.", "yulalab-web-load.somebody.workers.dev.yulalab.com",
  ];
  it.each(OURS)("under workers.dev only the trial's own Worker, never %s, even when a branch names it", (host) => {
    expect(() => allowedTarget(`https://${host}`, [host])).toThrow(ForbiddenTargetError);
    expect(() => trialAddress([host])).toThrow(ForbiddenTargetError);
    expect(() => trialAddress([TRIAL, host])).toThrow(ForbiddenTargetError);
  });

  it("a trial needs exactly one name, the one of its Worker, and here there is none", () => {
    expect(trialAddress([TRIAL])).toBe(`https://${TRIAL}`);
    expect(() => trialAddress()).toThrow(/holds 0 names/);
    for (const named of [[], [TRIAL, TRIAL], ["load.example.test"], ["127.0.0.1"], [`${TRIAL}:8443`], [`${TRIAL}/x`], [`x@${TRIAL}`]]) expect(() => trialAddress(named)).toThrow(ForbiddenTargetError);
    expect(() => allowedTarget(`https://${TRIAL}`)).toThrow(ForbiddenTargetError); // Its name alone opens nothing.
    expect(() => allowedTarget(`http://${TRIAL}`, [TRIAL])).toThrow(ForbiddenTargetError);
  });

  it("asks the inspector of its own Worker on this computer, whatever address the inspector names", () => {
    expect(inspectorSocket(9229, "ws://127.0.0.1:9229/core:user:site")).toBe("ws://127.0.0.1:9229/core:user:site");
    for (const said of ["ws://example.com/ws", "wss://yulalab.com:443/ws", "x:@example.com", "x:@example.com/ws", "x://example.com//example.com/ws", "ws://a//example.com/ws", "x:.example.com", "x:1@example.com:80/"]) {
      const { protocol, host, username, password } = new URL(inspectorSocket(9229, said));
      expect([protocol, host, username, password], said).toEqual(["ws:", "127.0.0.1:9229", "", ""]);
    }
    for (const port of [80, Number.NaN, "9229@example.com" as unknown as number]) expect(() => inspectorSocket(port, "ws://127.0.0.1/ws")).toThrow(ForbiddenTargetError);
  });

  it("sends from one place only, and the command takes no address", () => {
    const sources = Object.fromEntries(readdirSync(FOLDER).map((name) => [name, readFileSync(path.join(FOLDER, name), "utf8")]));
    const senders = Object.entries(sources).filter(([, text]) => /\.request\(|\bfetch\(|http\.get\(|net\.connect\(/.test(text)).map(([name]) => name);
    expect(senders.sort()).toEqual(["driver.ts", "stand.ts"]);
    expect(sources["driver.ts"].match(/\.request\(/g)).toHaveLength(1);
    expect(sources["stand.ts"].match(/net\.connect\(databasePort, "127\.0\.0\.1"\)|http\.get\(`\$\{address\}\/api\/health`/g)).toHaveLength(2);
    expect(sources["stand.ts"]).toContain("const address = `http://127.0.0.1:${port}`");
    expect(sources["run.ts"]).toContain('options: { out: { type: "string" }, scale: { type: "string", default: "1" } }');
    expect(sources["run.ts"]).toContain("createDriver(site.address,");
    expect(sources["trial.ts"]).toContain('options: { out: { type: "string" }, commit: { type: "string" } } });');
    expect(sources["trial.ts"]).toContain("const address = trialAddress();");
    expect(sources["trial.ts"].match(/createDriver\(/g)).toHaveLength(1);
    // A socket of the browser's kind is a way out as well: one, to the inspector of the run's own Worker, on this computer.
    const all = Object.values(sources).join("\n");
    expect(all.match(/\bnew WebSocket\b/g)).toHaveLength(1);
    expect(sources["worker-site.mjs"]).toContain('const { inspectorSocket } = await import("./target.ts");');
    expect(sources["worker-site.mjs"]).toContain("new WebSocket(inspectorSocket(inspectorPort, target.webSocketDebuggerUrl), {");
    expect(sources["worker-site.mjs"].match(/createDriver\(/g)).toHaveLength(1);
    expect(sources["worker-site.mjs"]).toContain("createDriver(`http://127.0.0.1:${inspectorPort}`,");
  });

  it("does not follow a redirect and takes paths only", async () => {
    let hits = 0;
    const server = http.createServer((_, response) => { hits += 1; response.writeHead(307, { location: "https://yulalab.com/" }).end(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const driver = createDriver(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { run: "test1" });
    closers.push(() => { driver.close(); server.close(); });
    expect((await driver.send("page", "/")).status).toBe(307);
    expect(hits).toBe(1);
    expect(driver.samples[0].outcome).toBe("wrong");
    for (const bad of ["//yulalab.com/", "https://yulalab.com/", "tr"]) await expect(driver.send("page", bad)).rejects.toThrow(TypeError);
    expect(hits).toBe(1);
  });
});

describe("the site's process", () => {
  it("cannot open a connection to another computer, and the mail provider's address is the pretended one", async () => {
    const paths: string[] = [];
    const server = http.createServer((request, response) => { paths.push(request.url ?? ""); response.writeHead(202).end(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const script = `
      const net = require("node:net"), tls = require("node:tls"), http = require("node:http");
      const code = (open) => new Promise((resolve) => { const s = open(); s.on("error", (e) => resolve(e.message)); s.on("connect", () => resolve("CONNECTED")); });
      (async () => {
        const out = [
          await code(() => net.connect(443, "site.invalid")), await code(() => net.connect({ port: 443, host: "192.0.2.1" })),
          await code(() => tls.connect(443, "site.invalid")), await code(() => tls.connect({ port: 443, host: "db.example.invalid" })),
          await code(() => new net.Socket().connect(5432, "192.0.2.1")), await code(() => http.get("http://site.invalid/")),
          await fetch("https://site.invalid/").then(() => "ANSWERED", (e) => e.cause.message),
          String((await fetch("https://api.sendgrid.com/v3/mail/send", { method: "POST", body: "{}" })).status),
        ];
        console.log(JSON.stringify(out));
        process.exit(0);
      })();`;
    // Not spawnSync: the pretended provider lives in this process.
    const [command, ...args] = walled([process.execPath, "--require", path.join(FOLDER, "local-only.cjs"), "-e", script]);
    const child = spawn(command, args, {
      env: { PATH: process.env.PATH, LOAD_PROVIDER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as unknown as NodeJS.ProcessEnv,
    });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.stderr.on("data", (chunk) => { text += chunk; });
    await new Promise((resolve) => child.on("close", resolve));
    expect(JSON.parse(text)).toEqual([...Array.from({ length: 7 }, () => "load run: only this computer"), "202"]);
    expect(paths).toEqual(["/v3/mail/send"]);
  });

  it("gets the kernel's wall where there is one", () => {
    expect(walled(["node", "x"], false)).toEqual(["node", "x"]);
    const [file, flag, rule, ...rest] = walled(["node", "x"], true);
    expect([file, flag, rest]).toEqual(["/usr/bin/sandbox-exec", "-p", ["node", "x"]]);
    expect(rule).toContain("(deny network-outbound)");
    if (process.platform !== "darwin") return;
    const probe = 'require("node:net").connect(443, "192.0.2.1").on("error", (e) => { console.log(e.code); process.exit(0); })';
    const [command, ...args] = walled([process.execPath, "-e", probe]);
    expect(spawnSync(command, args, { encoding: "utf8", timeout: 20_000 }).stdout.trim()).toBe("EPERM");
  });

  it("is asked only after it says itself that it holds the port, and answers for its memory", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-load-site-"));
    closers.push(() => rmSync(folder, { recursive: true }));
    const file = path.join(folder, "site.cjs");
    const asked = (hold: string) => writeFileSync(file, `
      const server = require("node:http").createServer((q, r) => r.end("ok"));
      ${hold}`);
    asked('server.listen(Number(process.argv[2]), "127.0.0.1");');
    const site = await startSite({}, [file]);
    closers.push(site.stop);
    expect((await fetch(`${site.address}/api/health`)).status).toBe(200);
    const memory = await site.collect();
    expect(memory.mb).toBeGreaterThan(0);
    expect(memory.rssMb).toBeGreaterThan(memory.mb);
    await site.stop();
    // The port taken by another program that answers everything: the run must not begin.
    asked(`require("node:child_process").spawn(process.execPath, ["-e", 'require("node:http").createServer((q, r) => r.end("other")).listen(' + process.argv[2] + ', "127.0.0.1"); setTimeout(() => process.exit(), 4000)'], { stdio: "ignore" });
      setTimeout(() => process.exit(1), 3000);`);
    await expect(startSite({}, [file])).rejects.toThrow(/the site did not start: its process ended by itself \(1\) after \d+ s, waiting for the site to say that it holds its port/);
  }, 60_000);

  it("says what it waited for and the last words of the site when it gives up, and leaves a slow one its time", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-load-slow-"));
    closers.push(() => rmSync(folder, { recursive: true }));
    const file = path.join(folder, "site.cjs");
    const [now, timer] = [performance.now.bind(performance), globalThis.setTimeout];
    // Twenty times as fast: the site is up after more than 64 of its seconds, which a count of 120 questions did not wait for.
    vi.spyOn(performance, "now").mockImplementation(() => now() * 20);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => timer(run, ms / 20)) as typeof setTimeout);
    try {
      writeFileSync(file, `setTimeout(() => require("node:http").createServer((q, r) => r.end("ok")).listen(Number(process.argv[2]), "127.0.0.1"), 3200);`);
      const site = await startSite({}, [file]);
      await site.stop();
      writeFileSync(file, `process.send({ kind: "waiting", what: "the copy of the build" }); console.log("still copying"); process.on("SIGTERM", () => { console.error("asked to end"); process.exit(0); }); setInterval(() => {}, 1000);`);
      await expect(startSite({}, [file])).rejects.toThrow(/did not start: given up after 1\d\d s, waiting for the copy of the build\nstill copying\nasked to end$/);
    } finally {
      vi.restoreAllMocks();
    }
  }, 60_000);

  it("does not start next to a settings file", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-load-env-"));
    closers.push(() => rmSync(folder, { recursive: true }));
    writeFileSync(path.join(folder, ".env.example"), "");
    expect(() => refuseSettingsFiles(folder)).not.toThrow();
    writeFileSync(path.join(folder, ".env.local"), "");
    expect(() => refuseSettingsFiles(folder)).toThrow(/\.env\.local/);
  });
});
