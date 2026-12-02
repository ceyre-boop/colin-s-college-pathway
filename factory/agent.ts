// The two kinds of Claude session the factory starts, both on Colin's Claude login (never an API
// key), both headless:
//
//   browse()  drives his real Chrome through the Claude in Chrome extension. It reads pages
//             written by strangers, so it gets the browser tools and NOTHING else: no shell, no
//             files. The worst a hostile page can do is make it return a bad answer, which Colin
//             sees on the review page before anything is sent.
//   think()   has no tools at all. It writes essays and matches form fields to the profile.

import { spawn } from "child_process";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

const CLAUDE = process.env.FACTORY_CLAUDE || join(homedir(), ".local", "bin", "claude");
export const BROWSE_MODEL = process.env.FACTORY_BROWSE_MODEL || "sonnet";
export const THINK_MODEL = process.env.FACTORY_THINK_MODEL || "opus";

export class AgentError extends Error {
  constructor(message: string, public limit = false) { super(message); }
}

function run(args: string[], input: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!existsSync(CLAUDE)) return reject(new AgentError(`claude not found at ${CLAUDE}`));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "ANTHROPIC_API_KEY" && k !== "ANTHROPIC_AUTH_TOKEN") env[k] = v;
    env.PATH = `${join(homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${env.PATH ?? ""}`;
    // A scratch folder as the working directory: no project instructions, no repo files in reach.
    const p = spawn(CLAUDE, ["-p", "--output-format", "json", ...args], { cwd: process.env.TMPDIR || "/tmp", env });
    let out = "", err = "";
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new AgentError(`timed out after ${Math.round(timeoutMs / 60000)} min`)); }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); reject(new AgentError(String(e))); });
    p.on("close", () => {
      clearTimeout(timer);
      let j: any;
      try { j = JSON.parse(out); } catch { return reject(new AgentError((err || out || "no answer").trim().slice(-400))); }
      const text = String(j.result ?? "");
      if (j.is_error) return reject(new AgentError(text.slice(-400) || "claude reported an error", /limit|quota|overloaded|rate/i.test(text)));
      resolve(text);
    });
    p.stdin.end(input);
  });
}

/** Colin often has more than one Chrome connected. The worker may only use the one he chose
 *  (apply/results/factory/browser.json: {"name","deviceId"}); it never picks for itself. */
export function browserRule(): string {
  let b: { name?: string; deviceId?: string } = {};
  try { b = JSON.parse(readFileSync(join(import.meta.dir, "..", "apply", "results", "factory", "browser.json"), "utf8")); } catch { /* none chosen */ }
  const chosen = b.deviceId || b.name
    ? `Colin chose this Chrome for scholarship work: name "${b.name ?? ""}", deviceId "${b.deviceId ?? ""}". If more than one browser is connected, call list_connected_browsers and select_browser on that one (match the deviceId, or failing that the exact name).`
    : "If more than one browser is connected, Colin has not chosen one.";
  return `WHICH CHROME: ${chosen} If you cannot use the chosen Chrome (it is not connected, or none was chosen and several are connected, or the browser tools are unavailable), do nothing else and reply with exactly {"status":"no-browser","result":"no-browser"}. Never pick a browser yourself and never use switch_browser.\n\n`;
}

/** Thrown when no usable Chrome is connected: the loop must stop, the job is not at fault. */
export class NoBrowser extends AgentError { constructor() { super("No usable Chrome: none chosen, or the chosen one is not connected.", true); } }

export const browse = (prompt: string, timeoutMs = 15 * 60_000) =>
  run(["--chrome", "--model", BROWSE_MODEL, "--allowedTools", "mcp__claude-in-chrome__*", "ToolSearch",
       "--disallowedTools", "Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "Agent", "Skill"], browserRule() + prompt, timeoutMs);

export const think = (prompt: string, timeoutMs = 8 * 60_000) =>
  run(["--model", THINK_MODEL, "--tools", ""], prompt, timeoutMs);

/** The last complete JSON object in a model's answer. Throws when there isn't one. */
export function lastJson<T = any>(text: string): T {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  for (const c of [...fenced.reverse(), text]) {
    for (let start = c.indexOf("{"); start >= 0; start = c.indexOf("{", start + 1)) {
      let depth = 0, inStr = false, esc = false;
      for (let i = start; i < c.length; i++) {
        const ch = c[i];
        if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) {
          try { return JSON.parse(c.slice(start, i + 1)) as T; } catch { break; }
        }
      }
    }
  }
  throw new AgentError("the worker's answer had no JSON in it");
}
