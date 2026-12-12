// Impeccable design detector for OpenCode.
// Runs `impeccable detect --json` after UI file edits and pushes findings back
// into the session as a synthetic message, mirroring Claude Code's PostToolUse hook.
// Only active in projects that opted in via `/impeccable hooks on`
// (i.e. .impeccable/config.json exists and hook.enabled is not false).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

const LAUNCHER = `${process.env.HOME}/.config/opencode/skills/impeccable/scripts/impeccable`;
const UI_EXTENSIONS = new Set([
  ".tsx", ".jsx", ".html", ".vue", ".svelte", ".astro",
  ".css", ".scss", ".sass", ".less",
]);
const EDIT_TOOLS = new Set(["edit", "write", "patch"]);
const DEFAULT_MAX_FINDINGS = 8;
const DEFAULT_MAX_CHARS = 8000;
const MIN_INTERVAL_MS = 5000;

function positiveLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export default {
  id: "impeccable-detector",
  async setup(ctx) {
    const root = ctx.location?.directory ?? process.cwd();
    const lastRun = new Map();

    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;
      if (!EDIT_TOOLS.has(event.tool)) return;

      const input = event.input ?? {};
      const raw = input.filePath ?? input.path ?? input.file;
      if (typeof raw !== "string" || raw.length === 0) return;

      const abs = isAbsolute(raw) ? raw : join(root, raw);
      if (!UI_EXTENSIONS.has(extname(abs))) return;

      const configPath = join(root, ".impeccable", "config.json");
      if (!existsSync(configPath)) return;
      let hook;
      try {
        hook = JSON.parse(readFileSync(configPath, "utf8"))?.hook;
        if (hook?.enabled === false) return;
      } catch {
        return;
      }

      const now = Date.now();
      if (now - (lastRun.get(abs) ?? 0) < MIN_INTERVAL_MS) return;
      lastRun.set(abs, now);

      const run = spawnSync(LAUNCHER, ["detect", "--json", abs], {
        cwd: root,
        timeout: 15000,
        encoding: "utf8",
      });
      // Impeccable exits with status 2 when a scan reports findings.
      if ((run.status !== 0 && run.status !== 2) || !run.stdout) return;

      let findings;
      try {
        findings = JSON.parse(run.stdout);
      } catch {
        return;
      }
      if (!Array.isArray(findings) || findings.length === 0) return;

      const maxFindings = positiveLimit(hook?.limits?.maxFindings, DEFAULT_MAX_FINDINGS);
      const maxChars = positiveLimit(hook?.limits?.maxChars, DEFAULT_MAX_CHARS);
      const shown = findings.slice(0, maxFindings).map((finding) => {
        const rule = finding.antipattern ?? finding.rule ?? "finding";
        const line = finding.line ? ` L${finding.line}` : "";
        const description = String(finding.description ?? "").split(" — ")[0];
        return `- ${rule}${line}: ${description}`;
      });
      if (findings.length > maxFindings) {
        shown.push(`- …他 ${findings.length - maxFindings} 件`);
      }

      const message = [
        `[impeccable detector] ${abs.slice(root.length + 1)} に ${findings.length} 件のデザイン指摘があります。`,
        ...shown,
        "実害のある指摘は修正してください。意図的な例外なら ignore を追加する前にユーザーへ1行で確認してください。",
      ].join("\n");
      const text = message.length > maxChars ? `${message.slice(0, maxChars - 1)}…` : message;

      if (event.sessionID) {
        await ctx.session.synthetic({ sessionID: event.sessionID, text });
      } else {
        console.error(text);
      }
    });
  },
};
