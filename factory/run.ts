// The application factory, one command.
//
//   bun factory/run.ts go              review page + keep preparing applications until the queue is empty
//   bun factory/run.ts plan            (re)build the queue from the scout's ranked list
//   bun factory/run.ts prep --n 5      prepare the next 5 (browser worker reads, writer drafts). Sends nothing.
//   bun factory/run.ts prep --slug x   prepare one
//   bun factory/run.ts send            send everything Colin approved on the review page
//   bun factory/run.ts serve           just the review page (http://localhost:4380)
//   bun factory/run.ts status
//
// Nothing is ever sent unless Colin pressed "Approve and send" on that application.

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { AgentError } from "./agent";
import { plan } from "./plan";
import { prepare } from "./prep";
import { mayNotSend, send } from "./submit";
import { DIR, PAUSE, allJobs, autoSend, counts, getJob, move, openItems, packetHash, shelve, type Job } from "./store";

const args = process.argv.slice(2);
const cmd = args[0] ?? "status";
const val = (f: string, d: string) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

/** One holder at a time. A lock left by a dead process is taken over. */
export function lock(name: string): (() => void) | null {
  mkdirSync(DIR, { recursive: true });
  const path = join(DIR, `${name}.lock`);
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8"));
    try { if (pid) { process.kill(pid, 0); return null; } } catch { /* dead: take it */ }
  }
  writeFileSync(path, String(process.pid));
  const release = () => { try { if (readFileSync(path, "utf8") === String(process.pid)) unlinkSync(path); } catch { /* gone */ } };
  process.on("exit", release);
  process.on("SIGINT", () => process.exit(130));
  process.on("SIGTERM", () => process.exit(143));
  return release;
}

const byOrder = (a: any, b: any) => (a.order ?? 1e9) - (b.order ?? 1e9);
const say = (s: string) => console.log(`[${new Date().toLocaleTimeString()}] ${s}`);

/** Under Colin's standing instruction: a packet with nothing open goes straight out. */
export function approveIfClean(j: Job): boolean {
  if (!autoSend() || j.state !== "ready" || !j.packet || openItems(j.packet).length) return false;
  // An "unknown" on eligibility is a real doubt about whether he qualifies: that one waits for him.
  if (j.packet.eligibility.some((e) => e.verdict !== "yes")) return false;
  for (const e of j.packet.essays) shelve(e.prompt, e.text, j.slug);
  move(j, "approved", { approvedAt: new Date().toISOString(), approvedBy: "standing-instruction", approvedHash: packetHash(j.packet) });
  return true;
}

export async function prepLoop(n: number, parallel: number, only = ""): Promise<void> {
  const release = lock("prep");
  if (!release) return say("Another prepare run is already going.");
  // Jobs left mid-prepare by a run that died go back in the queue.
  for (const j of allJobs()) if (j.state === "prepping") move(j, "queued");
  // The next job is looked up fresh every time, so a re-plan while this runs (new finds, a new
  // order) takes effect on the very next application.
  const claimed = new Set<string>();
  let left = n;
  const next = (): Job | undefined => {
    if (left <= 0) return undefined;
    const j = only ? (claimed.has(only) ? undefined : getJob(only) ?? undefined) : allJobs().filter((x) => x.state === "queued" && !claimed.has(x.slug)).sort(byOrder)[0];
    if (j) { claimed.add(j.slug); left--; }
    return j;
  };
  let stop = "";
  const work = async () => {
    for (let j = next(); j && !stop; j = next()) {
      if (existsSync(PAUSE)) { stop = "paused (~/ai-memory/PAUSE exists)"; break; }
      say(`reading  ${j.name}`);
      try {
        const done = await prepare(j);
        say(`${done.state === "ready" ? "READY   " : "blocked "} ${j.name}${done.reason ? ` (${done.blocker}: ${done.reason})` : ""}`);
        if (approveIfClean(done)) await sendLoop(1000);
      } catch (e) {
        if (e instanceof AgentError && e.limit) { move(j, "queued", { tries: Math.max(0, j.tries - 1) }); stop = e.message; break; }
        // Three failures in a row means something about this one is broken; stop retrying it.
        if (j.tries >= 3) move(j, "blocked", { blocker: "failed", reason: `The worker failed 3 times: ${String(e).slice(0, 200)}` });
        else move(j, "queued");
        say(`failed   ${j.name}: ${String(e).slice(0, 160)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, work));
  if (stop) say(`Stopped: ${stop}`);
  release();
}

export async function sendLoop(max: number): Promise<void> {
  const release = lock("send");
  if (!release) return say("Another send run is already going.");
  let sent = 0;
  // One at a time on purpose: these type into real forms in his name.
  for (const j of allJobs().filter((x) => x.state === "approved").sort((a, b) => (a.approvedAt ?? "").localeCompare(b.approvedAt ?? ""))) {
    if (sent >= max) break;
    const no = mayNotSend(j);
    if (no) { say(`held     ${j.name}: ${no}`); if (/changed after/.test(no)) move(j, "ready", { approvedAt: undefined, approvedHash: undefined }); continue; }
    say(`sending  ${j.name}`);
    let done: Job;
    try { done = await send(j); } catch (e) { say(`Stopped: ${String(e).slice(0, 200)}`); break; }
    say(`${done.state.padEnd(8)} ${j.name}${done.confirmation ? ` (${done.confirmation.slice(0, 80)})` : done.reason ? ` (${done.reason})` : ""}`);
    if (done.state === "submitted") sent++;
  }
  release();
}

function status(): void {
  const c = counts();
  console.log(`submitted ${c.submitted} · approved, waiting to send ${c.approved + c.submitting} · ready for you ${c.ready} · queued ${c.queued + c.prepping} · blocked ${c.blocked} · unconfirmed ${c.unconfirmed} · skipped ${c.skipped}`);
}

if (import.meta.main) {
  if (cmd === "plan") {
    const r = plan({ minMatch: Number(val("--min-match", "40")), limit: Number(val("--limit", "100000")) });
    console.log(`Added ${r.added} to the queue (${r.existing} were already there). Left out: ${Object.entries(r.dropped).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  } else if (cmd === "prep") {
    await prepLoop(Number(val("--n", "5")), Number(val("--parallel", "1")), val("--slug", ""));
    status();
  } else if (cmd === "send") {
    await sendLoop(Number(val("--max", "50")));
    status();
  } else if (cmd === "serve") {
    await import("./review").then((m) => m.serve());
  } else if (cmd === "go") {
    if (!allJobs().length) plan({});
    await import("./review").then((m) => m.serve());
    await prepLoop(Number(val("--n", "100000")), Number(val("--parallel", "2")));
    say("Queue is empty. The review page stays up.");
  } else {
    status();
  }
}
