# Application factory

Turns the scout's ranked list into sent applications, with Colin approving each one.

```
bun factory/run.ts go        # review page + prepare applications until the queue is empty
```

Then open **http://localhost:4380**. Or tell Claude: "start the scholarship factory".

## What happens to one scholarship

1. **Queue** (`plan.ts`, no AI). Reads `~/scholarships_found.json`. Leaves out anything under 40%
   match, past its deadline, or not open yet. Due in the next 45 days goes first, soonest first;
   the rest by expected value.
2. **Read** (`prep.ts`, browser worker). A headless Claude session drives Colin's real Chrome through
   the Claude in Chrome extension. It finds the sponsor's real application, checks it is open and
   that he qualifies, and writes down every field, essay prompt, upload and statement to agree to.
   It types nothing and is never given his contact details.
3. **Draft** (`prep.ts`, writer with no tools). Fills the fields from `identity/vault.json` and his
   earlier answers, and writes each essay from his real papers and his "How I think" answers
   (`~/voice`). It may only use facts in the profile. Anything it doesn't know stays empty.
4. **Review** (`review.ts`, the page). One application at a time: what goes in each field, the essay
   (editable), what he is agreeing to. Empty required fields are questions; each answer is saved
   and reused on every later form. **Approve and send** is the only thing that sends.
5. **Send** (`submit.ts`, browser worker). Types exactly the approved packet and presses submit once.
   If the form wants anything the packet doesn't have, it stops without sending and the application
   returns to the review page with the new questions.

## What it will not do

- Send anything Colin did not approve. The gate is in code (`mayNotSend`): approved state, the
  packet still matching the hash he approved, not already in `apply/results/submitted.json`, and
  no `~/ai-memory/PAUSE` file.
- Pay a fee, type an SSN, bank, card or ID number, make an account, type a password, or solve a
  CAPTCHA. Those land under **Needs you**.
- Apply on Bold.org, Fastweb, Niche or Raise.me. Their terms forbid automated applications; those
  are listed for him to do by hand.
- Apply where the sponsor bans AI help ("write it yourself"), where a recommendation letter is
  needed, or where he clearly doesn't qualify.
- Press submit twice. A send with no confirmation is marked **unconfirmed** and left for him to check.
- Claim anything in the profile's `doNotClaim` list (first-generation status).

## Where things live

| | |
|---|---|
| `apply/results/factory/jobs/<slug>.json` | one record per scholarship: state, packet, confirmation (gitignored) |
| `identity/factory-answers.json` | answers he gave once, reused everywhere (gitignored) |
| `identity/essay-library.json` | essays he approved, reused when the same prompt returns (gitignored) |
| `apply/results/submitted.json` | everything sent, shared with `apply/fill.ts` so nothing is sent twice |
| `state/events.jsonl` | the audit log: every send, with the approval time and packet hash |

## Other commands

```
bun factory/run.ts plan [--min-match 40]    # rebuild the queue after a scout run
bun factory/run.ts prep --n 5 [--parallel 2] # prepare a few, send nothing
bun factory/run.ts prep --slug <slug>
bun factory/run.ts send [--max 50]          # send what is approved (the page does this by itself)
bun factory/run.ts status
```

Each prepare or send is a full Claude session on the Max plan, so the real ceiling on volume is
the plan's usage limit. The loop stops by itself when it hits the limit and puts the job back.
