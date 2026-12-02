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

export interface Ranked { name: string; org: string; amount: number; amountText: string; deadline: string | null; url: string; source: string; match: number; expectedValue: number; flags?: string[] }
export interface RawBF { url: string; opens?: string | null; closes?: string | null }

export interface PlanOpts { minMatch?: number; now?: Date; soonDays?: number }

/** Which ranked listings are worth a browser worker right now, in the order to work them.
 *  Strong matches first (70%+, then 50%+, then the rest): the first real run spent its browser
 *  time on three 40% matches that were all ineligible. Inside a tier, anything due soon goes
 *  first (soonest first), then everything else by expected value. */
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
  const tier = (x: { match: number }) => (x.match >= 70 ? 0 : x.match >= 50 ? 1 : 2);
  take.sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    if (isSoon(a) !== isSoon(b)) return isSoon(a) ? -1 : 1;
    if (isSoon(a) && isSoon(b) && a.due!.getTime() !== b.due!.getTime()) return a.due!.getTime() - b.due!.getTime();
    return b.expectedValue - a.expectedValue;
  });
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
    if (have?.state === "queued") saveJob(Object.assign(have, { order, match: r.match, deadline: r.deadline }));
    if (have || submitted[slug]) { existing++; continue; }
    const job: Job & { order: number } = {
      slug, name: r.name, org: r.org, amount: r.amount, amountText: r.amountText, deadline: r.deadline, url: r.url,
      source: r.source, match: r.match, state: "queued", tries: 0, updatedAt: "", order,
    };
    saveJob(job);
    added++;
  }
  return { added, existing, dropped };
}
