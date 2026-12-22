/**
 * Five design boards of Braavolabs. Colours, sizes and interface labels come from the product's own web interface
 * (repository `braavolabs`, commit a34ca62a, `packages/ui`): `app/globals.css` (dark theme) and the English texts of
 * `messages/en.json`. Every name, amount, number and time in them is made up. Each board carries the words "Design
 * board" and "Made-up data", because it is a drawing and not a capture of the running app. Type: Hanken Grotesk.
 */
export const width = 1500;
export const height = 900;
/** The board is laid out at 1200 x 720 and drawn 1.25 times larger, so the words stay readable on a narrow page. */
export const layout = { width: 1200, height: 720, scale: 1.25 };

const ICON = {
  grid: "M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z",
  building: "M5 20V5h9v15M14 10h5v10M3 20h18M8 9h3M8 13h3M8 17h3",
  flow: "M4 5h6v5H4zM14 14h6v5h-6zM7 10v6.5h7",
  play: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 8.5v7l5.5-3.5z",
  inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1.5 3h3L15 13h5",
  check: "M5 12.5l4.5 4.5L19 7.5",
  draft: "M5 19l1-4L16 5l3 3L9 18zM14 7l3 3",
  chart: "M4 20h16M6 16l4-5 4 3 5-8",
  shield: "M12 3l8 3v6c0 5-3.5 7.6-8 9-4.5-1.4-8-4-8-9V6z",
  hub: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 9V4M9.5 14L5 18M14.5 14l4.5 4",
  gear: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  eye: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  scale: "M12 4v16M7 20h10M5 8h14M5 8l-2.5 6h5zM19 8l-2.5 6h5z",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
  right: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  person: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6",
};
const icon = (name, size = 18) =>
  `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${ICON[name]}"/></svg>`;

const CSS = `
*{box-sizing:border-box}html,body{margin:0}
body{width:1200px;height:720px;overflow:hidden;display:flex;background:#06070A;color:#E8EBF0;font:400 14px/1.45 "Hanken Grotesk";-webkit-font-smoothing:antialiased;position:relative;
background-image:radial-gradient(ellipse 80% 60% at 10% 20%,rgba(59,130,246,.10),transparent 50%),radial-gradient(ellipse 60% 80% at 90% 80%,rgba(37,99,235,.08),transparent 50%)}
.i{flex:none;display:block}h1,h2,p{margin:0}
aside{position:relative;width:204px;flex:none;background:#0B0D12;border-right:1px solid #232833;padding:16px 8px}
.brand{display:flex;align-items:center;gap:10px;padding:0 8px 16px;font-weight:700;font-size:13px;letter-spacing:.02em}
.brand img{width:30px;height:30px;border-radius:8px}
nav div{display:flex;align-items:center;gap:11px;padding:9px 10px;margin-bottom:2px;border-radius:10px;color:#9AA3B2;font-weight:500;font-size:13.5px;border-left:2px solid transparent}
nav .on{color:#60A5FA;background:rgba(59,130,246,.10);border-left-color:#60A5FA}
main{flex:1;min-width:0;padding:30px 34px 0}
h1{font-weight:700;font-size:26px;line-height:1.2;letter-spacing:-.02em}
.cap{color:#9AA3B2;font-size:13.5px;margin-top:5px}
.head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:22px}
.num{font-variant-numeric:tabular-nums}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:99px;font-size:11.5px;font-weight:600;border:1px solid;white-space:nowrap}
.amber{color:#FF9A50;background:rgba(255,122,26,.10);border-color:rgba(255,122,26,.3)}.red{color:#FF8A8A;background:rgba(255,77,77,.10);border-color:rgba(255,77,77,.3)}
.blue{color:#60A5FA;background:rgba(59,130,246,.10);border-color:rgba(59,130,246,.3)}
.chip{font-size:12px;padding:2px 9px;border-radius:99px;background:#232833;color:#B4BCC9}.chip.d{background:rgba(255,77,77,.12);color:#FF8A8A}
.dot{width:8px;height:8px;border-radius:9px;flex:none;display:inline-block}
.run{background:#FF7A1A;box-shadow:0 0 8px #FF7A1A}.done{background:#3B82F6}.wait{background:#5B6473}.bad{background:#FF4D4D}
.card{background:rgba(20,23,31,.82);border:1px solid #232833;border-radius:16px}
.btn{display:flex;align-items:center;justify-content:center;gap:7px;min-height:42px;padding:0 16px;border-radius:10px;font-size:14px;font-weight:600;background:#232833;border:1px solid #3A4150}
.btn.p{background:#2563EB;border-color:#2563EB;color:#fff}
.fs{display:flex;gap:7px}.fp{display:inline-flex;align-items:center;gap:7px;padding:6px 13px;border-radius:99px;font-size:12.5px;font-weight:500;border:1px solid rgba(255,255,255,.08);color:#9AA3B2;background:rgba(255,255,255,.02)}
.fp.on{color:#60A5FA;background:rgba(59,130,246,.06);border-color:rgba(59,130,246,.45)}.fp b{font-weight:500;opacity:.75}
.tabs{display:flex;gap:24px;border-bottom:1px solid #232833;margin-bottom:18px;color:#9AA3B2;font-weight:500}.tabs span{padding:9px 2px;margin-bottom:-1px}.tabs .on{color:#60A5FA;border-bottom:2px solid #60A5FA}
.lab{color:#9AA3B2;font-size:12px;font-weight:600}
.mark{position:absolute;left:20px;bottom:16px;color:#8C96A5;font-size:11.5px;line-height:1.45}
`;

const NAV = [
  ["grid", "Command Center"], ["building", "Workspaces"], ["flow", "AI Workflows"], ["play", "Runs"], ["inbox", "Inbox"], ["check", "Approvals"],
  ["draft", "Drafts"], ["chart", "Analytics"], ["shield", "Risk Shield"], ["hub", "Integrations"], ["gear", "Settings"],
];

function page({ fontUrl, logoUrl, active, body, css = "" }) {
  const nav = NAV.map(([i, l]) => `<div class="${l === active ? "on" : ""}">${icon(i)}<span>${l}</span></div>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><style>@font-face{font-family:"Hanken Grotesk";src:url(${fontUrl}) format("woff2");font-weight:100 900}${CSS}${css}</style>
<body><aside><div class="brand"><img src="${logoUrl}" alt="">BRAAVOLABS</div><nav>${nav}</nav><p class="mark">Design board<br>Made-up data</p></aside>${body}</body></html>`;
}

function approvals(assets) {
  const row = (chips, title, meta, on) => `<div class="card row ${on ? "on" : ""}"><p class="chips">${chips}</p><p class="t">${title}</p><p class="m num">${meta}</p></div>`;
  const field = (k, v) => `<div><p class="lab">${k}</p><p>${v}</p></div>`;
  return page({
    ...assets,
    active: "Approvals",
    css: `.row{padding:15px 17px;margin-bottom:11px}.row.on{border-color:rgba(255,77,77,.45);background:#14171F}.chips{display:flex;gap:8px;margin-bottom:8px}.t{font-size:16px;font-weight:600}.m{display:flex;gap:14px;align-items:baseline;margin-top:6px;color:#9AA3B2;font-size:13px}.m b{font-size:18px;color:#FF9A50}
.sheet{width:412px;flex:none;background:#14171F;border-left:1px solid #232833;padding:28px 26px;display:grid;gap:13px;align-content:start}.sheet h2{font-size:18px;line-height:1.3;font-weight:700}
.two{display:grid;grid-template-columns:1fr 1fr;gap:13px}.warn{border:1px solid rgba(255,77,77,.35);background:rgba(255,77,77,.06);border-radius:12px;padding:14px;display:grid;gap:9px}.warn p{font-size:13px;color:#B4BCC9}.warn .w{font-size:14px;font-weight:700;color:#E8EBF0}
.in{min-height:42px;border-radius:10px;border:1px solid #3A4150;background:#050609;padding:10px 13px;font-size:14px}.acts{display:grid;grid-template-columns:1fr 1fr;gap:10px}`,
    body: `<main><div class="head"><div><h1>Approval and safety center</h1><p class="cap">See exactly what each action will do before you decide.</p><p class="cap">Each approval is decided one by one.</p></div><span class="pill amber num">4 waiting</span></div>
${row('<span class="chip">Spend</span><span class="chip d">Needs confirmation</span>', "Pay for the October poster print", "<b>$48.00</b><span>Paper Lantern Studio</span><span>14:06</span>", true)}
${row('<span class="chip">Question</span>', "Which photo should lead the spring page?", "<span>Paper Lantern Studio</span><span>13:52</span>")}
${row('<span class="chip">Handoff</span>', "Pass the draft from Writer to Reviewer", "<span>Paper Lantern Studio</span><span>13:40</span>")}
${row('<span class="chip">Spend</span><span class="chip d">Needs confirmation</span>', "Buy one month of map tiles", "<b>$12.00</b><span>Green Route</span><span>11:18</span>")}</main>
<section class="sheet"><h2>Pay for the October poster print</h2>${field("What it will do", "Pays one invoice for 40 posters.")}
<div class="two">${field("Risk", '<b style="color:#FF8A8A">High</b>')}${field("Amount", '<b class="num">$48.00</b>')}${field("Undo", "Cannot be undone")}${field("Requested", '<span class="num">14:06</span>')}</div>
<div class="warn"><p class="w">This action needs a second step</p><p>It spends money, is high risk or cannot be undone.</p><p>Type “I approve sending” to enable Approve</p><div class="in">I approve sending</div><p>Reason (saved with your decision)</p><div class="in">Price checked with the printer</div></div>
<div class="acts"><div class="btn">Reject</div><div class="btn p">Approve</div></div></section>`,
  });
}

function runs(assets) {
  const states = { run: "Running", done: "Completed", wait: "Awaiting approval", bad: "Failed" };
  const rows = [
    ["Weekly reading list", "run_7f21a0", "Paper Lantern Studio", "run", "2 min ago", "3 / 5", "$0.18"],
    ["October poster print", "run_7f1c94", "Paper Lantern Studio", "wait", "9 min ago", "4 / 5", "$0.31"],
    ["Trail notes to page", "run_7eb802", "Green Route", "run", "14 min ago", "1 / 4", "$0.06"],
    ["Support answers draft", "run_7e60d3", "Green Route", "done", "1 hr ago", "5 / 5", "$0.22"],
    ["Photo captions", "run_7dd1e8", "Paper Lantern Studio", "bad", "2 hr ago", "2 / 4", "$0.09"],
    ["Newsletter draft", "run_7d4477", "Paper Lantern Studio", "done", "3 hr ago", "6 / 6", "$0.37"],
    ["Route price check", "run_7c9b15", "Green Route", "done", "5 hr ago", "3 / 3", "$0.11"],
  ];
  const line = ([name, id, place, state, at, steps, cost]) =>
    `<div class="r"><span class="n">${icon("flow", 17)}<span><b>${name}</b><small>${id}</small></span></span><span>${place}</span><span class="st"><i class="dot ${state}"></i>${states[state]}</span><span>${at}</span><span>${steps}</span><span class="e">${cost}</span></div>`;
  return page({
    ...assets,
    active: "Runs",
    css: `.bar{display:flex;gap:12px;align-items:center;margin-bottom:16px}.s{width:250px;display:flex;gap:9px;align-items:center;padding:9px 13px;border-radius:11px;border:1px solid #232833;background:#14171F;color:#8C96A5}
.r{display:grid;grid-template-columns:2.1fr 1.5fr 1.4fr .9fr .6fr .6fr;gap:14px;align-items:center;padding:12px 20px;color:#B4BCC9;font-size:13.5px;border-top:1px solid rgba(255,255,255,.05)}.r.h{border:0;color:#8C96A5;font-size:12px}.n{display:flex;gap:11px;align-items:center;color:#8C96A5}.n b{display:block;color:#E8EBF0;font-weight:600;font-size:14.5px;line-height:1.3}.n small{font-size:11.5px}.st{display:flex;gap:8px;align-items:center}.e{text-align:right;color:#E8EBF0}`,
    body: `<main><div class="head"><div><h1>Runs</h1><p class="cap num">7 total</p></div></div>
<div class="bar"><div class="s">${icon("search", 16)}Search runs</div><div class="fs num"><span class="fp on">All <b>7</b></span><span class="fp"><i class="dot run"></i>Running <b>2</b></span><span class="fp"><i class="dot done"></i>Completed <b>3</b></span><span class="fp"><i class="dot wait"></i>Pending <b>1</b></span><span class="fp"><i class="dot bad"></i>Failed <b>1</b></span></div></div>
<section class="card num"><div class="r h"><span>Pipeline</span><span>Workspace</span><span>Status</span><span>Started</span><span>Steps</span><span style="text-align:right">Spend</span></div>${rows.map(line).join("")}</section></main>`,
  });
}

function audit(assets) {
  const step = (n, who, what, tone, label, cost) =>
    `<div class="card st"><span class="k num">${n}</span><div><p class="t">${what}</p><p class="cap">${who}</p></div><span class="pill ${tone}">${label}</span><span class="num c">${cost}</span></div>`;
  return page({
    ...assets,
    active: "Runs",
    css: `.g{display:grid;grid-template-columns:1fr 292px;gap:20px;align-items:start}h2{font-size:15px;font-weight:600;margin-bottom:11px;display:flex;justify-content:space-between}h2 span{color:#9AA3B2;font-weight:400;font-size:13px}
.st{display:grid;grid-template-columns:32px 1fr auto 50px;gap:14px;align-items:center;padding:13px 17px;margin-bottom:10px}.k{width:32px;height:32px;border-radius:10px;background:#232833;display:grid;place-items:center;font-weight:600;color:#B4BCC9}.t{font-size:15px;font-weight:600}.st .cap{margin:1px 0 0;font-size:13px}.c{text-align:right;color:#B4BCC9;font-size:13.5px}
.box{padding:17px 18px;margin-bottom:14px}.box p{display:flex;justify-content:space-between;padding:7px 0;color:#9AA3B2;font-size:13.5px;border-top:1px solid rgba(255,255,255,.05)}.box p:first-of-type{border:0}.box b{color:#E8EBF0;font-weight:600}`,
    body: `<main><div class="head"><div><p class="cap" style="margin:0 0 4px">Run audit trail</p><h1>October poster print</h1><p class="cap num">Started 14:02 · Paper Lantern Studio</p></div><span class="pill amber">Awaiting approval</span></div>
<div class="g"><div><h2>Steps <span>5 steps</span></h2>
${step(1, "Planner", "Read the job and set the order", "blue", "Completed", "$0.04")}${step(2, "Researcher", "Compare three print offers", "blue", "Completed", "$0.11")}${step(3, "Writer", "Prepare the order text", "blue", "Completed", "$0.07")}${step(4, "Reviewer", "Check size, paper and price", "blue", "Completed", "$0.09")}${step(5, "Buyer", "Pay the invoice", "amber", "Awaiting approval", "$0.00")}</div>
<div class="num"><div class="card box"><h2>Run</h2><p>Status <b>Awaiting approval</b></p><p>Steps <b>4 / 5</b></p><p>Duration <b>4 min</b></p><p>Cost <b>$0.31</b></p></div>
<div class="card box"><h2>Approvals on this run <span>2 records</span></h2><p>Use the print offer <b style="color:#60A5FA">Approved</b></p><p>Pay the invoice <b style="color:#FF9A50">Pending</b></p></div></div></div></main>`,
  });
}

function risks(assets) {
  const stat = (n, label, dot) => `<div class="card s"><p><i class="dot ${dot}"></i>${label}</p><b class="num">${n}</b></div>`;
  const event = (tone, dot, label, text, at, more = "") =>
    `<div class="card ev ${dot}l"><div class="line"><i class="dot ${dot}"></i><span class="pill ${tone}">${label}</span><span class="x">${text}</span><span class="num">${at}</span>${icon(more ? "down" : "right", 15)}</div>${more}</div>`;
  return page({
    ...assets,
    active: "Risk Shield",
    css: `.ss{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:18px}.s{padding:16px 18px}.s p{display:flex;gap:9px;align-items:center;color:#9AA3B2;font-size:13px}.s b{display:block;font-size:30px;line-height:1.1;margin-top:9px;letter-spacing:-.02em}.fs{margin-bottom:16px}
.ev{margin-bottom:11px;border-left-width:2px}.runl{border-left-color:#FF7A1A}.badl{border-left-color:#FF4D4D}.donel{border-left-color:#60A5FA}.line{display:flex;gap:13px;align-items:center;padding:14px 18px;color:#9AA3B2}.x{flex:1;color:#E8EBF0;font-size:14.5px}.more{border-top:1px solid #232833;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;gap:20px;color:#B4BCC9;font-size:13.5px}.more .btn{min-height:36px;font-size:13px}`,
    body: `<main><div class="head"><div><h1>Risk Monitor</h1><p class="cap">Governance alerts and system activity</p></div></div>
<div class="ss">${stat(4, "Total risk events", "bad")}${stat(1, "Loop stops", "run")}${stat(1, "Cost anomalies", "run")}${stat(1, "Failed runs", "wait")}</div>
<div class="tabs num"><span class="on">Risk Events (4)</span><span>Activity Log (18)</span></div>
<div class="fs num"><span class="fp on">All <b>4</b></span><span class="fp"><i class="dot bad"></i>hard-stop <b>1</b></span><span class="fp"><i class="dot run"></i>loop-stop <b>1</b></span><span class="fp"><i class="dot run"></i>cost-stop <b>1</b></span><span class="fp"><i class="dot done"></i>spam-check <b>1</b></span></div>
${event("amber", "run", "Loop Detected", "Photo captions", "12:41", `<div class="more"><span>The same tool call came back five times. The run was stopped.</span><span class="btn">${icon("check", 15)}Acknowledge</span></div>`)}
${event("amber", "run", "Cost Anomaly", "Trail notes to page", "11:27")}${event("blue", "done", "Spam Protection", "Newsletter draft", "10:05")}${event("red", "bad", "Run Failed", "Photo captions", "09:58")}</main>`,
  });
}

function autonomy(assets) {
  const LEVELS = [["eye", "Supervised"], ["scale", "Balanced"], ["bolt", "Autonomous"]];
  const WORDS = {
    Supervised: "Pauses for your approval on every action that has a side effect.",
    Balanced: "Pauses on spend and risky actions; routine work runs on its own.",
    Autonomous: "Runs freely — only money and the five risk-stops can pause it.",
  };
  const agent = (name, role, tools, level) => `<div class="card ag"><div class="top"><span class="av">${icon("person", 19)}</span><div><p class="t">${name}</p><p class="cap">${role} · <span class="num">${tools} tools</span></p></div><span class="pill blue">Active</span></div>
<p class="lab">Autonomy</p><div class="seg">${LEVELS.map(([i, l]) => `<span class="${l === level ? "on" : ""}">${icon(i, 17)}${l}</span>`).join("")}</div><p class="cap">${WORDS[level]}</p><p class="cap money">${icon("lock", 13)}Money always needs your approval</p></div>`;
  return page({
    ...assets,
    active: "Workspaces",
    css: `.gr{display:grid;grid-template-columns:1fr 1fr;gap:16px}.ag{padding:18px 20px}.top{display:flex;gap:13px;align-items:center;margin-bottom:15px}.top div{flex:1}.t{font-size:16px;font-weight:600;line-height:1.3}.top .cap{margin:0}.av{width:38px;height:38px;border-radius:11px;display:grid;place-items:center;background:linear-gradient(135deg,#3B82F6,#2563EB);color:#fff}
.seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.06);border-radius:12px;margin:7px 0 9px}.seg span{display:grid;justify-items:center;gap:4px;padding:9px 4px;border-radius:9px;border:1px solid transparent;color:#9AA3B2;font-size:13px}.seg .on{color:#60A5FA;background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.4);font-weight:600}.money{display:flex;gap:6px;align-items:center}.money .i{color:#60A5FA}`,
    body: `<main><div class="head"><div><h1>Paper Lantern Studio</h1><p class="cap">4 agents configured</p></div></div>
<div class="tabs"><span>Overview</span><span class="on">Agents</span><span>Pipelines</span><span>Runs</span><span>Memory</span></div>
<div class="gr">${agent("Writer", "Drafts pages and letters", 3, "Balanced")}${agent("Researcher", "Finds and compares sources", 4, "Autonomous")}${agent("Reviewer", "Checks facts and tone", 2, "Balanced")}${agent("Buyer", "Prepares orders", 3, "Supervised")}</div></main>`,
  });
}

/** File name (without extension) and drawing, in the order of the product page. */
export const BOARDS = [
  ["design-board-01-approvals", approvals],
  ["design-board-02-runs", runs],
  ["design-board-03-run-audit", audit],
  ["design-board-04-risk-monitor", risks],
  ["design-board-05-agent-autonomy", autonomy],
];
