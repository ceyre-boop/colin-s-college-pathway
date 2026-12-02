// The review page: http://localhost:4380. The only place an application can be approved, and
// approving is what sends it. Local only: it binds to 127.0.0.1 and refuses any request that
// didn't come from its own page.

import { spawn } from "child_process";
import { join } from "path";
import { existsSync, unlinkSync, writeFileSync, mkdirSync } from "fs";
import { AUTO, DIR, autoSend, ROOT, allJobs, counts, essayProblems, getJob, move, openItems, packetHash, remember, saveJob, shelve, type Job } from "./store";

const PORT = Number(process.env.FACTORY_PORT || 4380);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

function view(j: Job) {
  return { ...j, open: j.packet ? openItems(j.packet) : [] };
}

export function state() {
  const jobs = allJobs();
  const order = (a: any, b: any) => (a.order ?? 1e9) - (b.order ?? 1e9);
  return {
    counts: counts(jobs),
    auto: autoSend(),
    ready: jobs.filter((j) => j.state === "ready").sort(order).map(view),
    sending: jobs.filter((j) => j.state === "approved" || j.state === "submitting").map((j) => ({ slug: j.slug, name: j.name, state: j.state })),
    blocked: jobs.filter((j) => j.state === "blocked" || j.state === "unconfirmed").sort(order).map((j) => ({ slug: j.slug, name: j.name, amountText: j.amountText, deadline: j.deadline, url: j.packet?.applyUrl || j.url, blocker: j.state === "unconfirmed" ? "unconfirmed" : j.blocker || "other", reason: j.reason || "" })),
    submitted: jobs.filter((j) => j.state === "submitted").sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? "")).map((j) => ({ slug: j.slug, name: j.name, amountText: j.amountText, at: j.submittedAt, confirmation: j.confirmation, url: j.packet?.applyUrl })),
  };
}

/** Start the sender in its own process so the page never waits on a browser. */
function kickSend(): void {
  spawn("bun", [join(ROOT, "factory", "run.ts"), "send"], { cwd: ROOT, detached: true, stdio: "ignore" }).unref();
}

type Body = Record<string, any>;
export const actions: Record<string, (b: Body) => unknown> = {
  field(b) {
    const j = getJob(String(b.slug)), f = j?.packet?.fields[Number(b.index)];
    if (!j || !f || j.state !== "ready") return { error: "not found" };
    const value = String(b.value ?? "").trim();
    f.value = value || null;
    f.from = value ? "colin" : "none";
    if (value && b.remember !== false && f.type !== "textarea") remember(f.label, value);
    saveJob(j);
    return view(j);
  },
  essay(b) {
    const j = getJob(String(b.slug)), e = j?.packet?.essays[Number(b.index)];
    if (!j || !e || j.state !== "ready") return { error: "not found" };
    const text = String(b.text ?? "").trim();
    if (text !== e.text) { e.text = text; e.from = "colin"; }
    e.problems = essayProblems(e);
    saveJob(j);
    return view(j);
  },
  approve(b) {
    const j = getJob(String(b.slug));
    if (!j?.packet || j.state !== "ready") return { error: "not found" };
    const open = openItems(j.packet);
    if (open.length) return { error: `Still open: ${open.join("; ")}` };
    // His approved essays go on the shelf, so the same prompt never needs writing twice.
    for (const e of j.packet.essays) shelve(e.prompt, e.text, j.slug);
    move(j, "approved", { approvedAt: new Date().toISOString(), approvedBy: "colin", approvedHash: packetHash(j.packet) });
    if (!process.env.FACTORY_NO_SEND) kickSend();
    return { ok: true };
  },
  auto(b) {
    mkdirSync(DIR, { recursive: true });
    if (b.on) writeFileSync(AUTO(), `Turned on from the review page ${new Date().toISOString()}\n`);
    else if (existsSync(AUTO())) unlinkSync(AUTO());
    return { auto: autoSend() };
  },
  skip(b) {
    const j = getJob(String(b.slug));
    if (!j || j.state === "submitted" || j.state === "submitting") return { error: "not found" };
    move(j, "skipped", { reason: String(b.reason || "You skipped it."), blocker: "skipped" });
    return { ok: true };
  },
  retry(b) {
    const j = getJob(String(b.slug));
    if (!j || (j.state !== "blocked" && j.state !== "skipped")) return { error: "not found" };
    move(j, "queued", { tries: 0, packet: undefined });
    return { ok: true };
  },
};

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const host = (req.headers.get("host") ?? "").split(":")[0];
  if (host !== "localhost" && host !== "127.0.0.1") return json({}, 403);
  if (req.method === "GET" && url.pathname === "/") return new Response(Bun.file(join(import.meta.dir, "review.html")), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  if (req.method === "GET" && url.pathname === "/api/state") return json(state());
  if (req.method === "POST" && url.pathname.startsWith("/api/")) {
    const origin = req.headers.get("origin") ?? "";
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return json({}, 403);
    const act = actions[url.pathname.slice(5)];
    if (!act) return json({}, 404);
    let body: Body = {};
    try { const b = await req.json(); if (b && typeof b === "object") body = b as Body; } catch { /* empty body */ }
    return json(act(body));
  }
  return json({}, 404);
}

export function serve() {
  const server = Bun.serve({ hostname: "127.0.0.1", port: PORT, fetch: handle });
  console.log(`Review page: http://localhost:${server.port}`);
  return server;
}
