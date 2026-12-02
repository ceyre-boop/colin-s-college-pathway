// The application factory's records. One JSON file per scholarship under apply/results/factory/jobs/
// (gitignored: it holds what gets typed into forms). Each process only writes the job it is working
// on, and every write is a rename, so the prep loop, the submitter and the review page can run at
// the same time without a database.

import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export const ROOT = join(import.meta.dir, "..");
export const DIR = process.env.FACTORY_DIR || join(ROOT, "apply", "results", "factory");
export const JOBS = () => join(DIR, "jobs");
export const ANSWERS = () => process.env.FACTORY_ANSWERS || join(ROOT, "identity", "factory-answers.json");
export const LIBRARY = () => process.env.FACTORY_LIBRARY || join(ROOT, "identity", "essay-library.json");
export const SUBMITTED = () => process.env.FACTORY_SUBMITTED || join(ROOT, "apply", "results", "submitted.json");
export const PAUSE = join(homedir(), "ai-memory", "PAUSE");
// Colin's standing instruction (2026-12-02: "I need them sent all the way ... if we do not submit
// right away it is wasted"). While this file exists, an application that comes out of preparation
// with nothing open is approved under that instruction and sent without waiting for a click.
// Anything with a question, a gap in an essay or a doubt still waits on the review page.
export const AUTO = () => join(DIR, "AUTO_SEND");
export const autoSend = () => existsSync(AUTO());

export type State =
  | "queued" // waiting for a browser worker to read the application
  | "prepping"
  | "ready" // packet built, waiting for Colin on the review page
  | "approved" // Colin pressed Approve and send; the only state the submitter acts on
  | "submitting"
  | "submitted"
  | "unconfirmed" // submit was pressed but no confirmation was seen; never resubmitted blindly
  | "blocked" // needs something only Colin can do, or can't be applied to at all
  | "skipped";

export interface Field {
  label: string;
  type: string; // text, textarea, select, radio, checkbox, date, upload...
  required: boolean;
  options?: string[];
  value: string | null; // null = nobody knows yet; Colin answers on the review page
  from: "profile" | "saved" | "colin" | "none";
  why?: string;
}

export interface Essay {
  prompt: string;
  wordLimit: number | null;
  charLimit: number | null;
  text: string;
  from: "written" | "library" | "colin";
  problems: string[]; // anything that must be fixed before it can go out
}

export interface Packet {
  preparedAt: string;
  applyUrl: string;
  sponsor: string;
  deadline: string | null;
  award: string | null;
  eligibility: { requirement: string; verdict: "yes" | "no" | "unknown"; why: string }[];
  aiPolicy: "allowed" | "prohibited" | "unknown";
  fields: Field[];
  essays: Essay[];
  attestations: string[]; // verbatim; approving the packet is agreeing to exactly these
  howToApply: string; // the worker's notes on reaching and working the form
  notes: string;
}

export interface Job {
  slug: string;
  name: string;
  org: string;
  amount: number;
  amountText: string;
  deadline: string | null;
  url: string; // the listing the scout found
  source: string;
  match: number;
  state: State;
  reason?: string; // why it is blocked/skipped, in plain words
  blocker?: string; // short code, groups the blocked list
  tries: number;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: "colin" | "standing-instruction";
  approvedHash?: string;
  submittedAt?: string;
  confirmation?: string;
  packet?: Packet;
}

export function readJson<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return fallback; }
}

export function writeJson(path: string, data: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  renameSync(tmp, path);
}

export const jobPath = (slug: string) => join(JOBS(), `${slug}.json`);
export const getJob = (slug: string): Job | null => (/^[a-z0-9-]+$/.test(slug) ? readJson<Job | null>(jobPath(slug), null) : null);

export function saveJob(j: Job): Job {
  j.updatedAt = new Date().toISOString();
  writeJson(jobPath(j.slug), j);
  return j;
}

export function allJobs(): Job[] {
  if (!existsSync(JOBS())) return [];
  return readdirSync(JOBS()).filter((f) => f.endsWith(".json")).map((f) => readJson<Job | null>(join(JOBS(), f), null)).filter((j): j is Job => !!j);
}

/** Move a job to a new state. Returns the saved job. */
export function move(j: Job, state: State, extra: Partial<Job> = {}): Job {
  Object.assign(j, extra, { state });
  if (state !== "blocked" && state !== "skipped") { delete j.reason; delete j.blocker; Object.assign(j, extra); }
  return saveJob(j);
}

export const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
export const normLabel = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
export const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** What must be true of an essay before it can be sent. Counting only, no judgement. */
export function essayProblems(e: Pick<Essay, "text" | "wordLimit" | "charLimit">): string[] {
  const out: string[] = [];
  const t = e.text.trim();
  if (!t) out.push("empty");
  if (/\[[^\]]{2,}\]/.test(t)) out.push("has a [gap] you need to fill");
  if (/[—–]/.test(t)) out.push("has a long dash");
  if (e.wordLimit && words(t) > e.wordLimit) out.push(`${words(t)} words, limit ${e.wordLimit}`);
  if (e.charLimit && t.length > e.charLimit) out.push(`${t.length} characters, limit ${e.charLimit}`);
  return out;
}

/** Everything still standing between a packet and Approve. Empty = can be approved. */
export function openItems(p: Packet): string[] {
  const out: string[] = [];
  for (const f of p.fields) if (f.required && (f.value === null || f.value === "")) out.push(`Answer: ${f.label}`);
  p.essays.forEach((e, i) => { for (const x of essayProblems(e)) out.push(`Essay ${i + 1}: ${x}`); });
  for (const e of p.eligibility) if (e.verdict === "no") out.push(`Not eligible: ${e.requirement}`);
  return out;
}

/** The part of a packet that gets sent. Approval is tied to this exact content. */
export function packetHash(p: Packet): string {
  return sha(JSON.stringify([p.applyUrl, p.fields.map((f) => [f.label, f.value]), p.essays.map((e) => [e.prompt, e.text]), p.attestations]));
}

// ---- answers Colin has given once, reused on every later form ----
export type Answers = Record<string, { label: string; value: string; at: string }>;
export const loadAnswers = (): Answers => readJson<Answers>(ANSWERS(), {});
export function remember(label: string, value: string): void {
  const a = loadAnswers();
  a[normLabel(label)] = { label, value, at: new Date().toISOString() };
  writeJson(ANSWERS(), a);
}

// ---- essays Colin has approved, reused when the same prompt comes up again ----
export type Library = Record<string, { prompt: string; text: string; words: number; at: string; slug: string }>;
export const loadLibrary = (): Library => readJson<Library>(LIBRARY(), {});
export const promptKey = (prompt: string) => sha(normLabel(prompt));
export function shelve(prompt: string, text: string, slug: string): void {
  const l = loadLibrary();
  l[promptKey(prompt)] = { prompt, text, words: words(text), at: new Date().toISOString(), slug };
  writeJson(LIBRARY(), l);
}

/** An approved essay for this exact prompt that already fits the limits, if there is one. */
export function fromLibrary(prompt: string, wordLimit: number | null, charLimit: number | null, lib = loadLibrary()): string | null {
  const hit = lib[promptKey(prompt)];
  if (!hit) return null;
  if (wordLimit && hit.words > wordLimit) return null;
  if (charLimit && hit.text.length > charLimit) return null;
  return hit.text;
}

export function counts(jobs = allJobs()): Record<State, number> {
  const c = { queued: 0, prepping: 0, ready: 0, approved: 0, submitting: 0, submitted: 0, unconfirmed: 0, blocked: 0, skipped: 0 } as Record<State, number>;
  for (const j of jobs) c[j.state] = (c[j.state] ?? 0) + 1;
  return c;
}
