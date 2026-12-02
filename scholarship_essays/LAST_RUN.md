# Last automated run

> 2026-12-02T11:18:31.160Z · `bun scout/daily.ts` · completed
> Log: `~/.claude/memory/scholarship-scout/daily-2026-12-02.log`

**Harvest:** 3125 ranked · 2806 low-match · 1 scam-flagged · sources not ok → careeronestop (biology):blocked, raise.me (probe):empty, appily/cappex (probe):empty, careeronestop (computer science):blocked, petersons (probe):empty, careeronestop (artificial intelligence):blocked, careeronestop (cancer):blocked, careeronestop (eagle scout):blocked, careeronestop (wrestling):blocked, careeronestop (transfer student):blocked, careeronestop (medicine):blocked, careeronestop (oncology):blocked, careeronestop (health):blocked, careeronestop (science):blocked, careeronestop (technology):blocked, unigo (our-scholarships):empty, careeronestop (engineering):blocked, careeronestop (research):blocked, careeronestop (chemistry):blocked, careeronestop (mathematics):blocked, careeronestop (michigan):blocked, careeronestop (community college):blocked, careeronestop (sophomore):blocked, careeronestop (undergraduate):blocked, careeronestop (low income):blocked, careeronestop (leadership):blocked, careeronestop (community service):blocked, careeronestop (volunteer):blocked, careeronestop (entrepreneurship):blocked, careeronestop (business):blocked, careeronestop (christian):blocked, careeronestop (athlete):blocked, unigo (by-major/biology-scholarships):empty, unigo (by-major/chemistry-scholarships):error, unigo (by-major/engineering-scholarships):empty, unigo (by-major/pre-med-scholarships):error, unigo (by-type/need-based-scholarships):empty, unigo (by-type/entrepreneurship-scholarships):empty, unigo (by-type/full-ride-scholarships):empty, unigo (athletic/wrestling-scholarships):empty, unigo (athletic/martial-arts-scholarships):error

| Step | Result | Detail |
|------|--------|--------|
| bigfuture harvest | **FAILED** | Next: bun scout/scout.ts --emit-app --limit 400 |
| scout + score + emit app data | ok | Wrote 30 scout entries → src/data/scoutFound.js (generated 2026-12-02T15:45:30.848Z) |
| rescore failed batches | **FAILED** | Blocked: careeronestop, unigo. Re-run when the source recovers. |
| regenerate topic bank | ok |   → scholarship_essays/TOPIC_BANK.md |
| emit essay kits | ok | Wrote 20 apply kits → /Users/taboost/colin-s-college-pathway/src/data/essays.js (unchanged — kept timestamp) |
| rebuild state projection | ok | Rebuilt 11 applications, 17 open checkpoint(s) (5 blocking), 0 resolved → /Users/taboost/colin-s-college-pathway/state/projection.json |
| deadline digest | ok | No open applications with a parsed deadline in this window. |

Nothing here submits an application. The chain ends at a ranked list, a topic bank,
and a deadline digest — every submit is Colin's own click.

_This file is written before the run commits, so it is part of that commit; whether the
commit and push succeeded is in the log above and in `git log`._
