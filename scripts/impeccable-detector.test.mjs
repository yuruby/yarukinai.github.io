import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = readFileSync(new URL("../.opencode/plugins/impeccable-detector.js", import.meta.url));

async function editWithDetector(t, { status = 2, limits, enabled = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "impeccable-hook-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { HOME } = process.env;
  process.env.HOME = root;
  let plugin;
  try {
    ({ default: plugin } = await import(`data:text/javascript;base64,${source.toString("base64")}#${encodeURIComponent(root)}`));
  } finally {
    if (HOME === undefined) delete process.env.HOME;
    else process.env.HOME = HOME;
  }
  const scripts = join(root, ".config/opencode/skills/impeccable/scripts");
  mkdirSync(scripts, { recursive: true });
  const launcher = join(scripts, "impeccable");
  writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n' '[{"rule":"first-rule","description":"First finding"},{"rule":"second-rule","description":"Second finding"}]'\nexit ${status}\n`);
  chmodSync(launcher, 0o755);
  mkdirSync(join(root, ".impeccable"));
  writeFileSync(join(root, ".impeccable/config.json"), JSON.stringify({ hook: { enabled, limits } }));
  let afterEdit;
  const messages = [];
  await plugin.setup({
    location: { directory: root },
    tool: { hook(name, callback) { assert.equal(name, "execute.after"); afterEdit = callback; } },
    session: { synthetic(message) { messages.push(message); } },
  });
  await afterEdit({ status: "completed", tool: "edit", input: { filePath: "index.html" }, sessionID: "test" });
  return messages;
}

test("reports findings when the detector exits with status 2", async (t) => {
  const messages = await editWithDetector(t);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sessionID, "test");
  assert.match(messages[0].text, /first-rule/);
  assert.match(messages[0].text, /second-rule/);
});

test("does not publish findings when the detector fails", async (t) => {
  assert.deepEqual(await editWithDetector(t, { status: 1 }), []);
});

test("does not publish findings when the hook is disabled", async (t) => {
  assert.deepEqual(await editWithDetector(t, { enabled: false }), []);
});

test("limits the number of findings shown", async (t) => {
  const [message] = await editWithDetector(t, { limits: { maxFindings: 1 } });
  assert.match(message.text, /first-rule/);
  assert.doesNotMatch(message.text, /second-rule/);
  assert.match(message.text, /他 1 件/);
});

test("limits the notification length", async (t) => {
  const [message] = await editWithDetector(t, { limits: { maxChars: 50 } });
  assert.ok(message.text.length <= 50);
  assert.ok(message.text.endsWith("…"));
});
