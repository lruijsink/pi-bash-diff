/** Run: npm test */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG, loadConfig, parseConfig } from "../extensions/bash-diff/config.ts";

test("a file holds only the options it changes", () => {
  assert.deepEqual(parseConfig('{"outputPreviewLines": 12}', "f"), { options: { outputPreviewLines: 12 }, problems: [] });
  assert.deepEqual(parseConfig("{}", "f"), { options: {}, problems: [] });
  assert.deepEqual(parseConfig('{"editPreviewLines": 2}', "f").options, { editPreviewLines: 2 });
});

test("wrong values, unknown options and bad files are left out and described", () => {
  const bad = parseConfig('{"editPreviewLines": "ten", "outputPreviewLines": -1, "editPreviewLine": 3, "x": 1.5}', "f");
  assert.deepEqual(bad.options, {});
  assert.equal(bad.problems.length, 4);
  assert.ok(bad.problems.some((p) => p.includes('unknown option "editPreviewLine"')));
  assert.ok(bad.problems.some((p) => p.includes('"outputPreviewLines" must be')));
  assert.ok(parseConfig("{nope", "f").problems[0].includes("not valid JSON"));
  assert.deepEqual(parseConfig("[1]", "f").problems, ["f: expected an object"]);
  // A good option next to a bad one is kept
  assert.deepEqual(parseConfig('{"editPreviewLines": 8, "outputPreviewLines": 2.5}', "f").options, { editPreviewLines: 8 });
});

test("files are layered over the defaults, later ones win, missing ones are skipped", () => {
  const dir = mkdtempSync(join(tmpdir(), "bash-diff-config-"));
  try {
    writeFileSync(join(dir, "user.json"), '{"editPreviewLines": 10, "outputPreviewLines": 20}');
    writeFileSync(join(dir, "project.json"), '{"outputPreviewLines": 3}');
    const none = loadConfig([join(dir, "missing.json")]);
    assert.deepEqual(none, { config: DEFAULT_CONFIG, problems: [] });
    const both = loadConfig([join(dir, "user.json"), join(dir, "missing.json"), join(dir, "project.json")]);
    assert.deepEqual(both, { config: { commandPreviewLines: 3, editPreviewLines: 10, outputPreviewLines: 3 }, problems: [] });
    // The defaults are not changed by a load
    assert.deepEqual(DEFAULT_CONFIG, { commandPreviewLines: 3, editPreviewLines: 5, outputPreviewLines: 3 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an option has a fewest rows: the one with the notice, which must hide two lines", () => {
  assert.deepEqual(parseConfig('{"commandPreviewLines": 2, "outputPreviewLines": 2, "editPreviewLines": 2}', "f").options, { commandPreviewLines: 2, outputPreviewLines: 2, editPreviewLines: 2 });
  const bad = parseConfig('{"commandPreviewLines": 1, "outputPreviewLines": 0, "editPreviewLines": 1}', "f");
  assert.deepEqual(bad.options, {});
  assert.ok(bad.problems.length === 3 && bad.problems.every((p) => p.includes("2 or more")), bad.problems.join("|"));
});
