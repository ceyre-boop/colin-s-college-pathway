import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

// Every test writes to a scratch folder, never to the real jobs, answers or submitted list.
const tmp = mkdtempSync(join(tmpdir(), "factory-test-"));
process.env.FACTORY_DIR = join(tmp, "factory");
process.env.FACTORY_ANSWERS = join(tmp, "answers.json");
process.env.FACTORY_LIBRARY = join(tmp, "library.json");
process.env.FACTORY_SUBMITTED = join(tmp, "submitted.json");
process.env.FACTORY_NO_SEND = "1";

const store = await import("./store");
const { deadlineDate, pick, odds } = await import("./plan");
const { approveIfClean } = await import("./run");
const { lastJson } = await import("./agent");
const { blockFor, forbiddenHost, mergeValues, lookPrompt } = await import("./prep");
const { mayNotSend, sendPrompt, addNewItems } = await import("./submit");
const review = await import("./review");

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const packet = (over: Partial<import("./store").Packet> = {}): import("./store").Packet => ({
  preparedAt: "2026-12-01T00:00:00Z", applyUrl: "https://sponsor.example/apply", sponsor: "Sponsor", deadline: "12/31/2026", award: "$1,000",
  eligibility: [{ requirement: "US undergraduate", verdict: "yes", why: "" }], aiPolicy: "unknown",
  fields: [{ label: "First name", type: "text", required: true, value: "Colin", from: "profile" }],
  essays: [{ prompt: "Why do you deserve this?", wordLimit: 50, charLimit: null, text: "Because I do the work.", from: "written", problems: [] }],
  attestations: ["I certify this is true."], howToApply: "", notes: "", ...over,
});
const job = (slug: string, over: Partial<import("./store").Job> = {}): import("./store").Job =>
  store.saveJob({ slug, name: slug, org: "Org", amount: 1000, amountText: "$1,000", deadline: null, url: "https://list.example/" + slug, source: "test", match: 60, state: "ready", tries: 1, updatedAt: "", packet: packet(), ...over });

describe("plan", () => {
  const now = new Date(2026, 11, 1, 12);
  test("deadlines: dated, bare month, unknown", () => {
    expect(deadlineDate("12/31/2026", now)!.getMonth()).toBe(11);
    expect(deadlineDate("March", now)!.getFullYear()).toBe(2027);
    expect(deadlineDate("December", now)!.getFullYear()).toBe(2026);
    expect(deadlineDate("verify at URL", now)).toBeNull();
    expect(deadlineDate(null, now)).toBeNull();
  });
  test("drops passed, low match, not open yet and duplicates; best odds of winning go first", () => {
    const r = (name: string, deadline: string | null, match: number, ev: number, url = name) => ({ name, org: "", amount: 1, amountText: "", deadline, url, source: "t", match, expectedValue: ev });
    const { take, dropped } = pick([
      r("Big national award", "05/01/2027", 80, 9000), r("Small soon", "12/10/2026", 50, 100), r("Passed", "11/15/2026", 90, 5000),
      r("Low", null, 10, 1), r("Small soon", "12/10/2026", 50, 100), r("Unopened", null, 70, 500, "bf"),
      r("Michigan Eagle Scout Scholarship", "03/01/2027", 60, 500), r("Mott Community College transfer award", null, 45, 900), r("Long shot", null, 45, 99999),
    ], [{ url: "bf", opens: "02/01/2027" }], { now });
    expect(take.map((t) => t.name)).toEqual(["Michigan Eagle Scout Scholarship", "Small soon", "Big national award", "Mott Community College transfer award", "Long shot"]);
    expect(dropped).toEqual({ "deadline passed": 1, "match under 40%": 1, duplicate: 1, "not open yet": 1 });
  });
  test("odds: a small field he fits beats a crowded one", () => {
    expect(odds({ name: "NESA Eagle Scout Scholarship" })).toBeGreaterThan(odds({ name: "National STEM Scholarship" }));
    expect(odds({ name: "$2,000 No Essay Scholarship" })).toBeLessThan(0);
    expect(odds({ name: "Flint Rotary award", description: "For Genesee County students in Michigan" })).toBeGreaterThanOrEqual(6);
  });
});

describe("worker answers", () => {
  test("lastJson finds the object after chatter and inside a fence", () => {
    expect(lastJson('Done.\n```json\n{"status":"open","notes":"a } brace"}\n```')).toEqual({ status: "open", notes: "a } brace" });
    expect(lastJson('here {"a":{"b":1}} ok')).toEqual({ a: { b: 1 } });
    expect(() => lastJson("no json")).toThrow();
  });
  test("the browser prompt never carries contact details", () => {
    const p = lookPrompt({ name: "X", org: "Y", url: "https://z" }, "- Name: Colin Eyre");
    expect(p).toContain("Never enter Colin's details");
    expect(p).not.toMatch(/@gmail|phone:/i);
  });
});

describe("blocks", () => {
  test("sites that forbid automation are done by hand", () => {
    expect(forbiddenHost("https://app.bold.org/scholarships/x")).toBe("bold.org");
    expect(forbiddenHost("https://www.fastweb.com/x")).toBe("fastweb.com");
    expect(forbiddenHost("https://kebold.org/x")).toBeNull();
    expect(blockFor({ status: "open", applyUrl: "https://bold.org/x" })!.blocker).toBe("by-hand");
  });
  test("AI ban, recommendation, ineligible, SSN and password all stop it", () => {
    const open = { status: "open" as const, applyUrl: "https://s.example/a" };
    expect(blockFor(open)).toBeNull();
    expect(blockFor({ ...open, aiPolicy: "prohibited" })!.blocker).toBe("write-it-yourself");
    expect(blockFor({ ...open, recommendations: 2 })!.blocker).toBe("recommendation");
    expect(blockFor({ ...open, eligibility: [{ requirement: "Texas resident", verdict: "no", why: "MI" }] })!.blocker).toBe("not-eligible");
    expect(blockFor({ ...open, fields: [{ label: "Social Security Number", type: "text", required: true }] })!.blocker).toBe("sensitive");
    expect(blockFor({ ...open, fields: [{ label: "Create a password", type: "text", required: true }] })!.blocker).toBe("needs-account");
    expect(blockFor({ status: "blocked", blocker: "fee", reason: "$25 fee" })).toEqual({ blocker: "fee", reason: "$25 fee" });
    expect(blockFor({ status: "open" })!.blocker).toBe("cant-find");
  });
  test("a choice that is not one of the form's options is dropped, unknown stays empty", () => {
    const f = mergeValues(
      [{ label: "State", type: "select", required: true, options: ["Michigan", "Ohio"] }, { label: "Class", type: "select", required: true, options: ["Freshman", "Sophomore"] }, { label: "How did you hear?", type: "text", required: true }, { label: "Transcript", type: "upload", required: true }],
      [{ label: "State", value: "MI" }, { label: "class", value: "sophomore", from: "profile" }, { label: "How did you hear?", value: null }, { label: "Transcript", value: "/no/such/file.pdf" }]);
    expect(f.map((x) => x.value)).toEqual([null, "sophomore", null, null]);
  });
});

describe("the send gate", () => {
  beforeAll(() => { job("gate"); });
  test("nothing goes without his approval of this exact packet", () => {
    const j = store.getJob("gate")!;
    expect(mayNotSend(j)).toMatch(/PAUSE|not approved/);
    const approved = { ...j, state: "approved" as const, approvedAt: "x", approvedHash: store.packetHash(j.packet!) };
    const gate = mayNotSend(approved);
    if (gate) expect(gate).toMatch(/PAUSE/); // a real pause file on this Mac also holds everything
    approved.packet!.essays[0].text = "Edited after approval.";
    expect(mayNotSend(approved)).toMatch(/PAUSE|changed after/);
  });
  test("already-submitted and open items hold it", () => {
    const j = job("gate2", { state: "approved", approvedAt: "x" });
    j.packet!.fields.push({ label: "Phone", type: "text", required: true, value: null, from: "none" });
    j.approvedHash = store.packetHash(j.packet!);
    expect(mayNotSend(j)).toMatch(/PAUSE|open items/);
    const k = job("gate3", { state: "approved", approvedAt: "x" });
    k.approvedHash = store.packetHash(k.packet!);
    store.writeJson(store.SUBMITTED(), { gate3: "2026-12-01" });
    expect(mayNotSend(k)).toMatch(/PAUSE|already submitted/);
  });
  test("the send prompt carries only approved values and the stop rules", () => {
    const p = packet({ fields: [{ label: "First name", type: "text", required: true, value: "Colin", from: "profile" }, { label: "Middle", type: "text", required: false, value: null, from: "none" }] });
    const s = sendPrompt({ name: "N", org: "O" }, p);
    expect(s).toContain('"First name"');
    expect(s).not.toContain('"Middle"');
    expect(s).toContain("Never press submit a second time");
    expect(s).toContain("do NOT submit");
  });
  test("what the form asked for beyond the packet comes back as questions", () => {
    const p = packet();
    addNewItems(p, [{ label: "Phone", type: "text" }, { label: "", type: "attestation", text: "I am over 18." }, { label: "Describe a challenge", type: "essay" }]);
    expect(store.openItems(p)).toEqual(["Answer: Phone", "Essay 2: empty"]);
    expect(p.attestations).toContain("I am over 18.");
  });
});

describe("sending right away", () => {
  test("off: nothing is approved without him. on: only a packet with nothing open and no doubt", () => {
    const clean = job("a1");
    expect(approveIfClean(clean)).toBe(false);
    store.writeJson(store.AUTO(), "on");
    const unsure = job("a2"); unsure.packet!.eligibility[0].verdict = "unknown";
    const gap = job("a3"); gap.packet!.fields.push({ label: "Phone", type: "text", required: true, value: null, from: "none" });
    expect(approveIfClean(unsure)).toBe(false);
    expect(approveIfClean(gap)).toBe(false);
    expect(approveIfClean(clean)).toBe(true);
    expect(store.getJob("a1")!.approvedBy).toBe("standing-instruction");
    expect(store.getJob("a2")!.state).toBe("ready");
    require("fs").unlinkSync(store.AUTO());
  });
});

describe("review page", () => {
  const call = (path: string, body: unknown, headers: Record<string, string> = { origin: "http://localhost:4380", host: "localhost:4380" }) =>
    review.handle(new Request("http://localhost:4380" + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));

  test("only its own page may post", async () => {
    job("r1");
    expect((await call("/api/approve", { slug: "r1" }, { origin: "https://evil.example", host: "localhost:4380" })).status).toBe(403);
    expect((await call("/api/approve", { slug: "r1" }, { origin: "http://localhost:4380", host: "evil.example" })).status).toBe(403);
    expect(store.getJob("r1")!.state).toBe("ready");
  });
  test("approve is refused while anything is open, then approves, shelves the essay and remembers answers", async () => {
    const j = job("r2");
    j.packet!.fields.push({ label: "How did you hear about us?", type: "text", required: true, value: null, from: "none" });
    j.packet!.essays[0].text = "I built it with [what you built].";
    store.saveJob(j);
    expect((await (await call("/api/approve", { slug: "r2" })).json()).error).toContain("Still open");
    await call("/api/field", { slug: "r2", index: 1, value: "BigFuture" });
    await call("/api/essay", { slug: "r2", index: 0, text: "I built it with my own hands." });
    expect(await (await call("/api/approve", { slug: "r2" })).json()).toEqual({ ok: true });
    const done = store.getJob("r2")!;
    expect(done.state).toBe("approved");
    expect(done.approvedHash).toBe(store.packetHash(done.packet!));
    expect(store.loadAnswers()["how did you hear about us"].value).toBe("BigFuture");
    expect(store.fromLibrary("Why do you deserve this?", 50, null)).toBe("I built it with my own hands.");
    expect(store.fromLibrary("Why do you deserve this?", 3, null)).toBeNull();
  });
  test("skip and try again", async () => {
    job("r3", { state: "blocked", blocker: "needs-account", reason: "x" });
    await call("/api/retry", { slug: "r3" });
    expect(store.getJob("r3")!.state).toBe("queued");
    await call("/api/skip", { slug: "r3" });
    expect(store.getJob("r3")!.state).toBe("skipped");
    expect((await (await call("/api/skip", { slug: "../../etc" })).json()).error).toBe("not found");
  });
});

describe("essay checks", () => {
  test("gaps, long dashes and limits are caught", () => {
    expect(store.essayProblems({ text: "Fine essay.", wordLimit: 10, charLimit: null })).toEqual([]);
    expect(store.essayProblems({ text: "I was [age] then — really.", wordLimit: 3, charLimit: 10 })).toEqual(["has a [gap] you need to fill", "has a long dash", "6 words, limit 3", "26 characters, limit 10"]);
  });
});
