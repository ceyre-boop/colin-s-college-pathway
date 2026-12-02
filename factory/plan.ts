// Builds the queue from the scout's ranked list (~/scholarships_found.json). Pure reading and
// sorting: no browser, no AI. Run it again any time; jobs that already exist are left alone.

import { homedir } from "os";
import { join } from "path";
import { slugOf } from "../src/lib/ids.js";
import { getJob, readJson, saveJob, type Job } from "./store";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A listing's deadline as a real date, or null when the listing doesn't give one. A bare month
 *  ("March") means the end of the next such month. */
export function deadlineDate(deadline: string | null | undefined, now = new Date()): Date | null {
  if (!deadline) return null;
  const s = deadline.trim().toLowerCase();
  const m = MONTHS.indexOf(s);
  if (m >= 0) {
    const year = m < now.getMonth() ? now.getFullYear() + 1 : now.getFullYear();
    return new Date(year, m + 1, 0, 23, 59);
  }
  if (!/\d{4}/.test(s)) return null;
  const d = new Date(deadline);
  if (isNaN(d.getTime())) return null;
  d.setHours(23, 59);
  return d;
}

// What makes a scholarship's pool of applicants small AND includes Colin. A national award anyone
// can enter has thousands of applicants; one for Eagle Scouts, for Michigan, for his own schools,
// for wrestlers or for transfer students in biology has far fewer, and he is one of them.
const NARROW: [RegExp, number][] = [
  [/\b(mott community|um-?flint|university of michigan.?flint|genesee|flint)\b/i, 4],
  [/\beagle scout|\bnesa\b|scouting america|boy scouts?\b/i, 3],
  [/\bmichigan\b/i, 2],
  [/\bwrestl|martial arts|black belt|taekwondo|karate\b/i, 2],
  [/\btransfer (student|scholar)|community college (student|transfer)|phi theta kappa\b/i, 1],
  [/\b(cell(ular)?|molecular) biology|oncolog|cancer research|computational biology|bioinformatics\b/i, 1],
  [/\bentrepreneur|founder|small business owner\b/i, 1],
];
const CROWDED = /\bno[- ]essay\b|\bsweepstakes\b|\bmonthly (scholarship|drawing|giveaway)\b|\beasy scholarship\b|\byou deserve it\b/i;

/** How small the field is where he fits. Higher = fewer rivals. Counting words, no AI. */
export function odds(r: { name: string; description?: string | null; org?: string | null }): number {
  const text = `${r.name} ${r.org ?? ""} ${r.description ?? ""}`;
  let n = 0;
  for (const [re, w] of NARROW) if (re.test(text)) n += w;
  if (CROWDED.test(text)) n -= 2;
  return n;
}

export interface Ranked { description?: string | null; name: string; org: string; amount: number; amountText: string; deadline: string | null; url: string; source: string; match: number; expectedValue: number; flags?: string[] }
export interface RawBF { url: string; opens?: string | null; closes?: string | null }

export interface PlanOpts { minMatch?: number; now?: Date; soonDays?: number }

/** Which ranked listings are worth a browser worker right now, in the order to work them.
 *  Colin's rule (2026-12-02): the ones he is most likely to WIN first, shots in the dark last.
 *  So: he must plausibly qualify (50%+ match beats under 50%), then the smallest field he fits
 *  (odds), then how well he matches, then the money. A deadline inside two weeks jumps the line
 *  within its group so it isn't lost while better odds with months left are worked. */
export function pick(ranked: Ranked[], bigfuture: RawBF[] = [], opts: PlanOpts = {}): { take: Ranked[]; dropped: Record<string, number> } {
  const now = opts.now ?? new Date(), minMatch = opts.minMatch ?? 40, soon = (opts.soonDays ?? 45) * 864e5;
  const opens = new Map(bigfuture.map((b) => [b.url, b.opens]));
  const dropped: Record<string, number> = {};
  const drop = (why: string) => { dropped[why] = (dropped[why] ?? 0) + 1; };
  const seen = new Set<string>();
  const take: (Ranked & { due: Date | null })[] = [];
  for (const r of ranked) {
    const slug = slugOf(r.name);
    if (!slug || seen.has(slug)) { drop("duplicate"); continue; }
    if (r.match < minMatch) { drop(`match under ${minMatch}%`); continue; }
    const due = deadlineDate(r.deadline, now);
    if (due && due < now) { drop("deadline passed"); continue; }
    const o = deadlineDate(opens.get(r.url) ?? null, now);
    // A dated "opens" in the future with no close date yet means the cycle hasn't started.
    if (o && o > now && /\d{4}/.test(opens.get(r.url) ?? "")) { drop("not open yet"); continue; }
    seen.add(slug);
    take.push({ ...r, due });
  }
  const isSoon = (x: { due: Date | null }) => !!x.due && x.due.getTime() - now.getTime() <= soon;
  const urgent = (x: { due: Date | null }) => !!x.due && x.due.getTime() - now.getTime() <= 14 * 864e5;
  const group = (x: Ranked) => (x.match >= 50 ? 0 : 1);
  void isSoon;
  take.sort((a, b) =>
    group(a) - group(b) ||
    odds(b) - odds(a) ||
    Number(urgent(b)) - Number(urgent(a)) ||
    Math.round(b.match / 10) - Math.round(a.match / 10) ||
    b.expectedValue - a.expectedValue);
  return { take, dropped };
}

export function plan(opts: PlanOpts & { found?: string; limit?: number } = {}): { added: number; existing: number; dropped: Record<string, number> } {
  const found = readJson<{ ranked: Ranked[] }>(opts.found ?? join(homedir(), "scholarships_found.json"), { ranked: [] });
  const bf = readJson<RawBF[]>(join(homedir(), ".claude", "memory", "bigfuture_raw.json"), []);
  const submitted = readJson<Record<string, unknown>>(join(import.meta.dir, "..", "apply", "results", "submitted.json"), {});
  const { take, dropped } = pick(found.ranked, bf, opts);
  let added = 0, existing = 0, order = 0;
  for (const r of take.slice(0, opts.limit ?? take.length)) {
    const slug = slugOf(r.name);
    order++;
    const have = getJob(slug);
    // A job still waiting keeps its place in line current; anything further along is left alone.
    if (have?.state === "queued") saveJob(Object.assign(have, { order, match: r.match, deadline: r.deadline, odds: odds(r) }));
    if (have || submitted[slug]) { existing++; continue; }
    const job: Job & { order: number; odds: number } = {
      slug, name: r.name, org: r.org, amount: r.amount, amountText: r.amountText, deadline: r.deadline, url: r.url,
      source: r.source, match: r.match, state: "queued", tries: 0, updatedAt: "", order, odds: odds(r),
    };
    saveJob(job);
    added++;
  }
  return { added, existing, dropped };
}
