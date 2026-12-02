/** Run: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "../extensions/bash-diff/parse.ts";
import { blocksToText, scriptBlock, formatDuration, writingBlock, hintBlock, sidebarColumns, sidebarWidthFor, DIFF_PREVIEW_LINES, OUTPUT_ID, readsBlock, renderBlocks, type Block, type Change, type Item, type Style, type View } from "../extensions/bash-diff/render.ts";
import { placeItem } from "../extensions/bash-diff/place.ts";
import type { Measure } from "../extensions/bash-diff/wrap.ts";

const style = { dim: (t: string) => t, command: (t: string) => t, verb: (t: string) => t, output: (t: string) => t, heading: (t: string) => t };
// Five rows for the script and the output, whatever the defaults are: the tests that are about them say so
const view: View = { isOpen: () => false, commandPreviewLines: 5, outputPreviewLines: 5 };
const open: View = { ...view, isOpen: () => true };
// Rows are as wide as their characters, tags excluded, so that a row's width can be checked
const textWidth = (t: string) => t.replace(/<[^>]*>/g, "").length;
const measure: Measure = { width: textWidth, slice: (t, start, length) => [...t].slice(start, start + length).join("") };
// A view with room for the sidebar: 80 columns, its text 16
const sided: View = { ...view, width: 80, sidebarWidth: 16, measure: textWidth };
/** What the sidebars of the items say at their bottom (`+5 lines`), in order. */
const counts = (blocks: Block[]) => blocks.flatMap((b) => (b.kind === "item" ? b.sidebar?.bottom ?? [] : []));
const renderResult = (changes: Change[], omitted: number, output: string, st: Style, v: View) => blocksToText(renderBlocks(changes, omitted, output, st, v));
const change = (path: string, diff: string, status: Change["status"] = "modified"): Change => ({
  path,
  status,
  added: diff.split("\n").filter((l) => l.startsWith("+")).length,
  removed: diff.split("\n").filter((l) => l.startsWith("-")).length,
  diff,
});

/** Commands from their text, or from [text, connector] pairs. */
const cmds = (...commands: Array<string | [string, Command["connector"]]>): Command[] =>
  commands.map((c) => (typeof c === "string" ? { text: c, connector: "" } : { text: c[0], connector: c[1] }));
const scriptItem = (commands: string[] | Command[], v: View = view, st: Style = style) =>
  scriptBlock(typeof commands[0] === "string" ? cmds(...(commands as string[])) : (commands as Command[]), st, v);
const scriptItems = (commands: string[] | Command[], v: View = view, st: Style = style) => [scriptItem(commands, v, st)];
const commandText = (commands: string[] | Command[], v: View = view, st: Style = style) => scriptItems(commands, v, st).flatMap((item) => item.lines).join("\n");

test("a script that fits in the rows as it is written is plain: the prompt, then the rest", () => {
  assert.equal(commandText(["git status"]), "$ git status");
  assert.equal(commandText(cmds(["cat a", "&&"], ["git status", ";"], "ls")), "$ cat a &&\n│ git status ;\n│ ls");
  const [item, ...more] = scriptItems(["a", "b"]);
  assert.deepEqual([more.length, item.expandable], [0, false]);
  // Two lines are under the limit: they stay two lines, the second behind the bar, no ⏎
  assert.equal(commandText(["git status\\\n  --short"]), "$ git status\\\n│   --short");
  // A command after one with several rows has a marker of its own, so it isn't taken for a continuation
  assert.equal(commandText(cmds("cat a <<EOF\nx\nEOF", "ls")), "$ cat a <<EOF\n│ x\n│ EOF\n│ ls");
  // Nothing is openable, global expanded mode or not
  assert.equal(scriptItems(["ls", "pwd"], { ...view, isOpen: () => true })[0].expandable, false);
});

test("collapsed, a command that doesn't fit the rows left is one row with ⏎ for its newlines, and there is a notice", () => {
  const two = cmds(["cat > f <<'EOF'\n  x\nEOF", "&&"], "cat f");
  assert.equal(commandText(two, { ...view, commandPreviewLines: 3 }), "$ cat > f <<'EOF' ⏎ x ⏎ EOF &&\n┊ cat f ...");
  // One item, the first row to the notice: a click or the pointer on any row is on the script
  const items = scriptItems(two, { ...view, commandPreviewLines: 3 });
  assert.deepEqual([items.length, items[0].id, items[0].expandable, items[0].lines.length], [1, "script", true, 2]);
  // Only the command that needs it: what comes before fits as it is, and what comes after is joined
  const mixed = cmds("a\nb", "c\nd\ne\nf", "g");
  assert.equal(commandText(mixed, { ...view, commandPreviewLines: 5 }), "$ a\n│ b\n│ c ⏎ d ⏎ e ⏎ f\n┊ g ...");
});

test("collapsed, a script is cut to the limit in rows, the last one has the notice", () => {
  const four = cmds("a", "b", "c", "d");
  // Fits the limit: whole
  assert.equal(commandText(four, { ...view, commandPreviewLines: 4 }), "$ a\n│ b\n│ c\n│ d");
  // Over it by two: the limit's rows. By one: one fewer, so that the notice hides two lines
  assert.equal(commandText([...four, ...cmds("e", "f", "g")], { ...view, commandPreviewLines: 4 }), "$ a\n│ b\n│ c\n┊ d ...");
  assert.equal(commandText(four, { ...view, commandPreviewLines: 3 }), "$ a\n┊ b ...");
  assert.equal(commandText([...four, ...cmds("e")], { ...view, commandPreviewLines: 4 }), "$ a\n│ b\n┊ c ...");
  // The default is five rows, the notice taking none of its own
  assert.equal(commandText(cmds("a", "b", "c", "d", "e")).split("\n").length, 5);
  assert.equal(commandText(cmds("a", "b", "c", "d", "e", "f")).split("\n").length, 4);
  assert.equal(commandText(cmds("a", "b", "c", "d", "e", "f", "g")).split("\n").length, 5);
});

test("open, the script is all of its commands, in one item: a click on any row closes it", () => {
  const script = cmds(["git status", "&&"], ["cat > a <<EOF\n1\n2\nEOF", "&&"], ["cat > b <<EOF\n1\n2\n3\n4\n5\nEOF", "&&"], "echo done");
  const items = scriptItems(script, { ...view, isOpen: (id) => id === "script", commandPreviewLines: 3 });
  assert.equal(
    items.flatMap((item) => item.lines).join("\n"),
    ["$ git status &&", "│ cat > a <<EOF", "│ 1", "│ 2", "│ EOF &&", "│ cat > b <<EOF", "│ 1", "│ 2", "│ 3", "│ 4", "│ 5", "│ EOF &&", "│ echo done"].join("\n"),
  );
  // One item, all rows: a click on any of them, the `$` row too, closes it
  assert.deepEqual(items.map((i) => [i.id, i.expandable]), [["script", true]]);
  // A long single line is not cut when open
  const long = commandText(cmds("a", "x".repeat(300)), { ...view, width: 40, isOpen: () => true, commandPreviewLines: 1 });
  assert.ok(long.includes("x".repeat(300)));
});

test("changed files with their diffs, then the output", () => {
  const files = [change("a.ts", " 1 a\n 2 b\n 3 c\n-4 y\n+4 z\n 5 d\n 6 e\n 7 f"), change("b.ts", "+1 new", "added"), { path: "c.ts", status: "deleted" as const, added: 0, removed: 1 }];
  // Collapsed: only the changed lines, with a notice since there is more to the diff of a.ts
  assert.equal(
    renderResult(files, 0, "done\n", style, view),
    [
      "",
      "▶ edited a.ts +1 -1",
      "│ -4 y",
      "┊ +4 z ...",
      "",
      "+ created b.ts +1",
      "│ +1 new",
      "",
      "✕ deleted c.ts",
      "",
      "● output",
      "│ done",
    ].join("\n"),
  );
  // Open: the whole diff, unchanged lines included
  assert.equal(
    renderResult(files.slice(0, 1), 0, "", style, { ...view, isOpen: () => true }),
    ["", "▼ edited a.ts +1 -1", "│  1 a", "│  2 b", "│  3 c", "│ -4 y", "│ +4 z", "│  5 d", "│  6 e", "│  7 f"].join("\n"),
  );
});

test("collapsed, a diff has no unchanged lines and no ellipsis, expanded it has them", () => {
  const diff = ["    ...", "  9 nine", " 10 ten", "-11 eleven", "+11 11", " 12 twelve", " 13 thirteen", "    ..."].join("\n");
  const collapsed = renderResult([change("a.ts", diff)], 0, "", style, view).split("\n");
  assert.deepEqual(collapsed.slice(2), ["│ -11 eleven", "┊ +11 11 ..."]);
  const open = renderResult([change("a.ts", diff)], 0, "", style, { ...view, isOpen: () => true }).split("\n");
  assert.deepEqual(open.slice(2), diff.split("\n").map((l) => `│ ${l}`));
  // A diff that is only changes has nothing more to show: no notice, nothing to open
  const whole = renderResult([change("b.ts", "+1 a\n+2 b", "added")], 0, "", style, view);
  assert.ok(!whole.includes("┊") && whole.includes("+ created b.ts"));
  // The changes of several hunks run together, the unchanged lines between them are not shown
  const hunks = ["-1 a", "+1 b", "    ...", " 40 x", "-41 c", "+41 d"].join("\n");
  assert.deepEqual(renderResult([change("c.ts", hunks)], 0, "", style, view).split("\n").slice(2), ["│ -1 a", "│ +1 b", "│ -41 c", "┊ +41 d ..."]);
});

test("nothing changed and nothing printed gives nothing", () => {
  assert.equal(renderResult([], 0, "", style, view), "");
  assert.equal(renderResult([], 0, "hi\n", style, view), "\n● output\n│ hi"); // two blank lines before the heading
});

test("files without a diff are listed with a note", () => {
  const text = renderResult([{ path: "logo.png", status: "modified", added: 0, removed: 0, note: "binary" }], 0, "", style, view);
  assert.equal(text, "\n± edited logo.png (binary)");
});

test("a long diff is cut while collapsed and opens on its own", () => {
  const long = (n: number) => Array.from({ length: n }, (_, i) => `+${i + 1} line`).join("\n");
  const files = [change("a.ts", long(65)), change("b.ts", long(65)), change("c.ts", long(5))];
  assert.equal(DIFF_PREVIEW_LINES, 5);
  const diffLines = (text: string) => text.split("\n").filter((l) => /^[│┊] \+/.test(l)).length;
  const headers = (text: string) => text.split("\n").filter((l) => /^[▶▼±+✕➜]/.test(l));

  // Collapsed: 5 changed lines for each long diff, the notice on the last, a chevron on them. A diff of 5 lines fits the limit
  const collapsed = renderResult(files, 0, "", style, view);
  assert.equal(diffLines(collapsed), 5 + 5 + 5);
  assert.equal(collapsed.split("\n").filter((l) => l.startsWith("┊")).length, 2);
  assert.deepEqual(headers(collapsed), ["▶ edited a.ts +65 -0", "▶ edited b.ts +65 -0", "± edited c.ts +5 -0"]);

  // Opening one file opens that file only, and its chevron points down
  const aOpen = renderResult(files, 0, "", style, { ...view, isOpen: (id) => id === "file:a.ts" });
  assert.equal(diffLines(aOpen), 65 + 5 + 5);
  assert.equal(aOpen.split("\n").filter((l) => l.startsWith("┊")).length, 1);
  assert.deepEqual(headers(aOpen), ["▼ edited a.ts +65 -0", "▶ edited b.ts +65 -0", "± edited c.ts +5 -0"]);
});

test("which items a click can open", () => {
  const long = Array.from({ length: 65 }, (_, i) => `+${i + 1} line`).join("\n");
  const out = Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join("\n");
  const blocks = renderBlocks([change("a.ts", long), change("b.ts", "+1 x")], 0, out, style, view);
  const items = blocks.flatMap((b) => (b.kind === "item" ? [[b.id, b.expandable]] : []));
  assert.deepEqual(items, [["file:a.ts", true], ["file:b.ts", false], [OUTPUT_ID, true]]);
  // Short output has nothing to open
  assert.deepEqual(renderBlocks([], 0, "hi", style, view).flatMap((b) => (b.kind === "item" ? [b.expandable] : [])), [false]);
});

test("changed files beyond the listed ones are counted", () => {
  assert.ok(renderResult([change("a", "+1 x")], 3, "", style, view).endsWith("... and 3 more changed files"));
});

test("collapsed output is five rows: its first five lines, the notice on the last, behind a bar under the heading", () => {
  const out = Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join("\n") + "\n";
  assert.equal(
    renderResult([], 0, out, style, view),
    ["", "▶ output", "│ l1", "│ l2", "│ l3", "│ l4", "┊ l5 ..."].join("\n"),
  );
  // Open, all of it, and the chevron points down
  const expanded = renderResult([], 0, out, style, open).split("\n");
  assert.equal(expanded.length, 1 + 1 + 12);
  assert.equal(expanded[1], "▼ output");
  assert.equal(expanded.at(-1), "│ l12");
  // Short output has nothing to open: a dot, like a command that has nothing to open
  assert.equal(renderResult([], 0, "hi", style, view).split("\n")[1], "● output");
  // An empty line keeps the bar continuous
  assert.deepEqual(renderResult([], 0, "a\n\nb", style, view).split("\n").slice(2), ["│ a", "│", "│ b"]);
});

test("every marker and the bar are dim, the text next to them has its own style", () => {
  const tagged: Style = {
    dim: (t) => `<d>${t}</d>`,
    command: (t) => `<c>${t}</c>`,
    verb: (t) => `<v>${t}</v>`,
    output: (t) => `<o>${t}</o>`,
    heading: (t) => `<h>${t}</h>`,
  };
  const long = Array.from({ length: 9 }, (_, i) => `+${i + 1} x`).join("\n");
  const lines = [
    ...scriptItems(cmds("cat > f <<EOF\nx\nEOF", "ls"), view, tagged).flatMap((item) => item.lines),
    ...blocksToText(renderBlocks([change("a.ts", long), change("b.ts", "+1 x")], 0, "1\n2\n3\n4\n5\n6\n7\n", tagged, view)).split("\n"),
  ];
  assert.ok(lines.includes("<d>$</d> <c>cat > f <<EOF</c>")); // the prompt
  assert.ok(lines.includes("<d>│</d> <c>ls</c>")); // a command after the first, behind the bar
  assert.ok(lines.includes("<d>│</d> <c>x</c>")); // the bar of a continuation line
  assert.ok(lines.includes("<d>▶</d> <v>edited</v> a.ts <d>+9</d> <d>-0</d>"));
  assert.ok(lines.includes("<d>±</d> <v>edited</v> b.ts <d>+1</d> <d>-0</d>")); // arrow
  assert.ok(lines.includes("<d>▶</d> <h>output</h>"));
  assert.ok(renderResult([], 0, "x", tagged, view).includes("<d>●</d> <h>output</h>"));
  assert.ok(lines.includes("<d>│</d> <o>1</o>")); // bar
});

test("a deleted file is listed by name, never with its content or a line count", () => {
  const text = renderResult([{ path: "c.ts", status: "deleted", added: 0, removed: 3, diff: "-1 a\n-2 b\n-3 c" }], 0, "", style, view);
  assert.equal(text, "\n✕ deleted c.ts");
});

test("a move shows where the file was and is, with counts only if it changed too", () => {
  const text = renderResult(
    [
      { path: "b.ts", from: "a.ts", status: "moved", added: 0, removed: 0 },
      { path: "d.ts", from: "c.ts", status: "moved", added: 1, removed: 1, diff: "-1 x\n+1 y" },
    ],
    0,
    "",
    style,
    view,
  );
  assert.equal(text, "\n➜ moved a.ts to b.ts\n➜ moved c.ts to d.ts +1 -1\n│ -1 x\n│ +1 y");
});

test("every kind of change has its own symbol", () => {
  const kinds: Change["status"][] = ["modified", "added", "deleted"];
  const heads = renderResult(kinds.map((status) => ({ path: "f", status, added: 0, removed: 0 })), 0, "", style, view)
    .split("\n")
    .filter(Boolean);
  assert.deepEqual(heads, ["± edited f +0 -0", "+ created f +0", "✕ deleted f"]);
});

test("symbols have the color of their kind, chevrons and dots stay dim", () => {
  const colored: Style = { ...style, dim: (t) => `<d>${t}</d>`, symbol: (kind, t) => `<${kind}>${t}</${kind}>` };
  const changes: Change[] = [
    { path: "a", status: "modified", added: 1, removed: 0, diff: "+1 x" },
    { path: "b", status: "added", added: 1, removed: 0, diff: "+1 x" },
    { path: "c", status: "deleted", added: 0, removed: 1 },
    { path: "e", from: "d", status: "moved", added: 0, removed: 0 },
  ];
  const lines = renderResult(changes, 0, "", colored, view).split("\n").filter((l) => !l.includes("│"));
  assert.deepEqual(
    lines.filter(Boolean).map((l) => l.split(" ")[0]),
    ["<edited>±</edited>", "<created>+</created>", "<moved>➜</moved>", "<deleted>✕</deleted>"],
  );
  assert.deepEqual(readsBlock([{ path: "f" }], colored, view)?.lines.map((l) => l.split(" ")[0]), ["<read>●</read>"]);
  // An item that can open shows a chevron instead of its symbol, in the same color
  const long = Array.from({ length: 9 }, (_, i) => `+${i + 1} x`).join("\n");
  const longEdit = renderResult([change("a.ts", long)], 0, "", colored, view).split("\n");
  assert.ok(longEdit.includes("<edited>▶</edited> edited a.ts <created>+9</created> <d>-0</d>"));
  // ... and its bars, notice included, have the color of the kind
  assert.ok(longEdit.includes("<edited>│</edited> +1 x"));
  assert.ok(longEdit.includes("<edited>┊</edited> +5 x <d>...</d>"));
  const created = renderResult([{ ...change("b.ts", long), status: "added" }], 0, "", colored, view).split("\n");
  assert.ok(created.includes("<created>▶</created> created b.ts <created>+9</created>"));
  assert.ok(created.includes("<created>│</created> +1 x"));
  // The output's chevron and bar stay dim
  const out = renderResult([], 0, "1\n2\n3\n4\n5\n6\n7\n", colored, view).split("\n");
  assert.ok(out.includes("<d>▶</d> output") && out.includes("<d>│</d> 1"));
});

test("the connector follows the command, faint, on its last row", () => {
  const tagged: Style = { ...style, dim: (t) => `<d>${t}</d>`, command: (t) => `<c>${t}</c>` };
  assert.deepEqual(commandText(cmds(["cat a", "&&"], "ls"), view, tagged).split("\n"), ["<d>$</d> <c>cat a</c> <d>&&</d>", "<d>│</d> <c>ls</c>"]);
  const script = cmds(["cat a <<EOF\nx\nEOF", "&&"], "cat b");
  // As written, on the last line
  assert.equal(commandText(script), "$ cat a <<EOF\n│ x\n│ EOF &&\n│ cat b");
  // Collapsed to a row, at the end of it
  assert.equal(commandText(script, { ...view, commandPreviewLines: 3 }), "$ cat a <<EOF ⏎ x ⏎ EOF &&\n┊ cat b ...");
  // Open, on its last line
  assert.equal(commandText(script, { ...view, commandPreviewLines: 2, isOpen: () => true }), "$ cat a <<EOF\n│ x\n│ EOF &&\n│ cat b");
});

test("a command too long for the row is cut one column before the edge, and the script opens to its whole", () => {
  const fitting: Style = {
    ...style,
    fit: (text, max) => (text.length <= max ? { text, truncated: false } : { text: text.slice(0, max - 3) + "...", truncated: true }),
  };
  const script = cmds([`${"x".repeat(100)}`, "&&"]);
  const at = (width: number, v: Partial<View> = {}) => scriptItems(script, { ...view, width, ...v }, fitting);

  const wide = at(120);
  assert.equal(wide[0].expandable, false); // fits: 100 + prompt + connector is under 120 - 1
  assert.equal(wide[0].lines[0], `$ ${"x".repeat(100)} &&`);

  // The script is only cut: the row ends with its ellipsis and the connector, and has no notice (no
  // lines to count, and the footer says how to open it)
  const narrow = at(60, { measure: (t) => t.length });
  assert.ok(narrow[0].expandable);
  assert.equal(narrow[0].lines[0].length, 60 - 1);
  assert.ok(narrow[0].lines[0].startsWith("$ xxx") && narrow[0].lines[0].endsWith("... &&"), narrow[0].lines[0]);
  assert.equal(narrow[0].lines.length, 1);

  // Open, the whole command
  assert.equal(at(60, { isOpen: () => true })[0].lines[0], `$ ${"x".repeat(100)} &&`);
  // Without a width nothing is cut
  assert.equal(scriptItems(script, view, fitting)[0].expandable, false);
  // A script of several lines per command is cut on its row too, with the ⏎ between the lines
  const both = scriptItems(cmds(`${"y".repeat(100)}\nz`), { ...view, width: 60 }, fitting);
  assert.ok(both[0].lines[0].endsWith("..."));
});

test("an item under the pointer has white markers and bars, only if it can open", () => {
  const hot: Style = { ...style, dim: (t) => `<d>${t}</d>`, hot: (t) => `<hot>${t}</hot>`, symbol: (kind, t) => `<${kind}>${t}</${kind}>` };
  const over = (id: string): View => ({ ...view, isHovered: (x) => x === id });
  const out = "1\n2\n3\n4\n5\n6\n7\n";

  // The output, open to hover: its chevron, its bars and its notice
  const lines = renderResult([], 0, out, hot, over("output")).split("\n");
  assert.ok(lines.includes("<hot>▶</hot> output"));
  assert.ok(lines.includes("<hot>│</hot> 1"));
  assert.ok(lines.includes("<hot>┊</hot> 5 <d>...</d>"));
  // Not hovered: dim as before
  assert.ok(renderResult([], 0, out, hot, view).split("\n").includes("<d>▶</d> output"));

  // A long diff turns white too, over the color of its kind
  const long = Array.from({ length: 9 }, (_, i) => `+${i + 1} x`).join("\n");
  const diff = renderResult([change("a.ts", long)], 0, "", hot, over("file:a.ts")).split("\n");
  assert.ok(diff.includes("<hot>▶</hot> edited a.ts <created>+9</created> <d>-0</d>"));
  assert.ok(diff.includes("<hot>│</hot> +1 x"));

  // Collapsed, the script lights up from the first row down: the `$`, and the bar of the last row with its notice
  const collapsed = scriptItems(cmds("cat <<EOF\nx\nEOF", "ls"), { ...over("script"), commandPreviewLines: 3 }, hot);
  assert.deepEqual(collapsed[0].lines, ["<hot>$</hot> cat <<EOF <d>⏎</d> x <d>⏎</d> EOF", "<hot>┊</hot> ls <d>...</d>"]);
  // Not hovered, the `$` is the prompt's own
  assert.equal(scriptItems(cmds("cat <<EOF\nx\nEOF", "ls"), { ...view, commandPreviewLines: 3 }, hot)[0].lines[0], "<d>$</d> cat <<EOF <d>⏎</d> x <d>⏎</d> EOF");
  // A script with nothing to open does not light up at all
  assert.deepEqual(scriptItems(["ls"], over("script"), hot)[0].lines, ["<d>$</d> ls"]);
  // Open, all of it lights up
  const openScript = scriptItems(cmds("a\nb", "c"), { ...over("script"), isOpen: () => true, commandPreviewLines: 1 }, hot);
  assert.deepEqual(openScript[0].lines, ["<hot>$</hot> a", "<hot>│</hot> b", "<hot>│</hot> c"]);
  // Short output has nothing to open either
  assert.ok(renderResult([], 0, "hi", hot, over("output")).split("\n").includes("<d>●</d> output"));
});

test("the duration is written as the stock tool writes it", () => {
  assert.equal(formatDuration(0), "0.0s");
  assert.equal(formatDuration(540), "0.5s");
  assert.equal(formatDuration(12_340), "12.3s");
  assert.equal(formatDuration(65_000), "1m 5s");
  assert.equal(formatDuration(3_723_000), "1h 2m 3s");
});

test("the label of a line has the color of its symbol", () => {
  const colored: Style = {
    ...style,
    verb: (t) => `<v>${t}</v>`,
    symbol: (kind, t) => `<${kind}>${t}</${kind}>`,
    label: (kind, t) => `<${kind}-label>${t}</${kind}-label>`,
  };
  assert.deepEqual(readsBlock([{ path: "f" }], colored, view)?.lines, ["<read>●</read> <read-label>read</read-label> f"]);
  const changes: Change[] = [
    { path: "a", status: "modified", added: 0, removed: 0, diff: "+1 x" },
    { path: "b", status: "added", added: 0, removed: 0, diff: "+1 x" },
    { path: "c", status: "deleted", added: 0, removed: 1 },
    { path: "e", from: "d", status: "moved", added: 0, removed: 0 },
  ];
  const headers = renderResult(changes, 0, "", colored, view).split("\n").filter((l) => l && !l.includes("│"));
  assert.deepEqual(headers.map((l) => l.match(/<(\w+)-label>(\w+)</)?.slice(1)), [
    ["edited", "edited"],
    ["created", "created"],
    ["moved", "moved"],
    ["deleted", "deleted"],
  ]);
  // Without a label hook the plain verb style is used
  assert.deepEqual(readsBlock([{ path: "f" }], { ...colored, label: undefined }, view)?.lines, ["<read>●</read> <v>read</v> f"]);
});

// The cut is a plain "..." here, as pi's styling does it in index.ts
const fitting: Style = { ...style, fit: (t, max) => (t.length <= max ? { text: t, truncated: false } : { text: t.slice(0, Math.max(0, max - 3)) + "...", truncated: true }) };
const readFiles = ["README.md", "tests/feature.test.ts", "docs/too-long-to-fit-collapsed.md", "docs/too-long-to-fit-even-when-expanded-fully-in-the-tui-either-way-it-goes.md"].map((path) => ({ path }));

test("reads are one line that opens to the list", () => {
  // All of it fits: nothing to open
  const fits = readsBlock(readFiles.slice(0, 2), fitting, { ...view, width: 60 })!;
  assert.deepEqual(fits.lines, ["● read README.md, tests/feature.test.ts"]);
  assert.equal(fits.expandable, false);

  // Too long: the path that doesn't fit is cut, the rest counted
  const folded = readsBlock(readFiles, fitting, { ...view, width: 74 })!;
  assert.deepEqual(folded.lines, ["▶ read README.md, tests/feature.test.ts, docs/too-long-to-fit... (1 more)"]);
  assert.equal(folded.expandable, true);
  assert.equal(folded.id, "reads");

  // Open: a path per line, lined up under the first, the last cut to the row
  const list = readsBlock(readFiles, fitting, { ...open, width: 74 })!;
  assert.deepEqual(list.lines, [
    "▼ read README.md",
    "│      tests/feature.test.ts",
    "│      docs/too-long-to-fit-collapsed.md",
    "│      docs/too-long-to-fit-even-when-expanded-fully-in-the-tui-either...",
  ]);
  assert.ok(list.lines.every((l) => l.length <= 73));
});

test("a read with a range keeps it, and a path cut off on its own is expandable like any cut", () => {
  const ranged = readsBlock([{ path: "a.ts", range: "1-3" }, { path: "b.ts" }], fitting, { ...view, width: 60 })!;
  assert.deepEqual(ranged.lines, ["● read a.ts:1-3, b.ts"]);
  const single = readsBlock([{ path: "x".repeat(80) }], fitting, { ...open, width: 40 })!;
  // Expandable exactly when the collapsed line is cut off (its open line is cut to the row as well)
  assert.equal(single.expandable, true);
  assert.equal(single.lines.length, 1);
  assert.ok(single.lines[0].length <= 39);
  assert.equal(readsBlock([], fitting, view), undefined);
});

test("a path with little room left goes under the count instead of being cut to nothing", () => {
  const rows = readsBlock([{ path: "README.md" }, { path: "src/some/deep/path.ts" }, { path: "z.ts" }], fitting, { ...view, width: 33 })!;
  assert.deepEqual(rows.lines, ["▶ read README.md (2 more)"]);
});

test("the reads marker and bars are blue, white when hovered", () => {
  const colored: Style = { ...style, symbol: (k, t) => `<${k}>${t}</${k}>`, hot: (t) => `<hot>${t}</hot>` };
  const o = readsBlock(readFiles, colored, { ...open, width: 70, isHovered: () => true })!;
  assert.ok(o.lines[0].startsWith("<hot>▼</hot>"));
  assert.ok(o.lines[1].startsWith("<hot>│</hot>"));
  const c = readsBlock(readFiles, colored, { ...open, isOpen: () => false, width: 70 })!;
  assert.ok(c.lines[0].startsWith("<read>▶</read>"));
});

test("a cut path's ellipsis is outside its link, and expandable matches the line being cut off", () => {
  const linked: Style = { ...fitting, dim: (t) => `<d>${t}</d>`, path: (p, link = true, shown = p) => (link ? `<a ${p}>${shown}</a>` : shown) };
  const cutLine = readsBlock(readFiles, linked, { ...view, width: 74 })!.lines[0];
  assert.ok(cutLine.includes("<a docs/too-long-to-fit-collapsed.md>docs/too-long-to-fit</a><d>...</d> <d>(1 more)</d>"), cutLine);
  const list = readsBlock(readFiles, linked, { ...open, width: 74 })!.lines;
  assert.ok(list[3].endsWith("</a><d>...</d>"), list[3]);
  // Whole on the line: not cut, not expandable. Cut or counted: expandable
  for (const [width, expandable] of [[200, false], [74, true], [30, true]] as const) {
    const item = readsBlock(readFiles.slice(0, 2), fitting, { ...view, width })!;
    const cutOff = item.lines[0].includes("...") || item.lines[0].includes("more)");
    assert.equal(item.expandable, cutOff, `width ${width}`);
    if (width === 200) assert.equal(item.expandable, expandable);
  }
});

test("the ellipsis of a cut command and the ⏎ between lines are dim, the command text keeps its style", () => {
  const colored: Style = { ...fitting, dim: (t) => `<d>${t}</d>`, command: (t) => `<c>${t}</c>` };
  // A row cut for the width has its ellipsis, and nothing is added to it
  const item = scriptItems(cmds(["echo " + "x".repeat(60), "&&"]), { ...view, width: 30 }, colored)[0];
  assert.equal(item.lines[0], "<d>$</d> <c>echo xxxxxxxxxxxxxxxx</c><d>...</d> <d>&&</d>");
  assert.equal(commandText(cmds("a\nb\nc"), { ...view, commandPreviewLines: 1 }, colored), "<d>$</d> <c>a </c><d>⏎</d><c> b </c><d>⏎</d><c> c</c> <d>...</d>");
  // Opened, nothing is cut and nothing is dim
  const full = scriptItems(cmds("echo " + "x".repeat(60)), { ...open, width: 30 }, colored)[0];
  assert.ok(!full.lines[0].includes("<d>...</d>"));
});

test("the counts are green for added lines and red for removed ones, a zero stays dim", () => {
  const colored: Style = { ...style, dim: (t) => `<d>${t}</d>`, symbol: (k, t) => `<${k}>${t}</${k}>` };
  const header = (c: Change) => renderResult([c], 0, "", colored, view).split("\n").find((l) => l.includes("a.ts"))!;
  assert.ok(header(change("a.ts", "-1 x\n+1 y\n+2 z")).endsWith("<created>+2</created> <deleted>-1</deleted>"));
  assert.ok(header(change("a.ts", "+1 new", "added")).endsWith("<created>+1</created>"));
});

test("a range follows the path as the stock read tool writes it, yellow and outside the link", () => {
  const colored: Style = { ...fitting, range: (t) => `<y>${t}</y>`, path: (p, link = true, shown = p) => (link ? `<a ${p}>${shown}</a>` : shown) };
  assert.deepEqual(readsBlock([{ path: "README.md", range: "5-9" }], colored, { ...view, width: 60 })!.lines, ["● read <a README.md>README.md</a><y>:5-9</y>"]);
  // A cut path: the ellipsis comes before the range, which is part of the width
  const cutPath = readsBlock([{ path: "docs/" + "x".repeat(40), range: "5-9" }], colored, { ...view, width: 30 })!.lines[0];
  assert.ok(cutPath.endsWith("</a>...<y>:5-9</y>"), cutPath);
  assert.ok([...cutPath.replace(/<[^>]*>/g, "")].length <= 29, cutPath);
});

const gone = (path: string, note?: string): Change => ({ path, status: "deleted", added: 0, removed: 0, ...(note ? { note } : {}) });

test("deleted files are one folded line after the other changes, and open to a list", () => {
  const four = [gone("a.ts"), gone("docs/b.md"), gone("src/very/long/path/to/c.ts"), gone("d.ts")];
  const text = (v: View) => renderResult([change("e.ts", "+1 new", "added"), ...four], 0, "", fitting, v);
  // Whole on the line: the symbol and no chevron
  assert.equal(renderResult(four.slice(0, 2), 0, "", fitting, { ...view, width: 80 }), "\n✕ deleted a.ts, docs/b.md");
  assert.equal(renderResult([gone("c.ts")], 0, "", fitting, view), "\n✕ deleted c.ts");
  // Too long: cut and counted, a chevron
  assert.equal(text({ ...view, width: 50 }).split("\n").at(-1), "▶ deleted a.ts, docs/b.md, src/very/l... (1 more)");
  // Open: a line each, lined up, the other changes first
  assert.equal(
    text({ ...open, width: 50 }),
    ["", "+ created e.ts +1", "│ +1 new", "", "▼ deleted a.ts", "│         docs/b.md", "│         src/very/long/path/to/c.ts", "│         d.ts"].join("\n"),
  );
  const item = renderBlocks(four, 0, "", fitting, { ...view, width: 50 }).find((b) => b.kind === "item" && b.id === "deleted");
  assert.equal(item?.kind === "item" && item.expandable, true);
  // Counts saved with older calls are not shown
  assert.equal(renderResult([{ ...gone("c.ts"), removed: 12 }], 0, "", fitting, view), "\n✕ deleted c.ts");
});

test("deleted files are not linked, and show a note, dim", () => {
  const colored: Style = { ...fitting, dim: (t) => `<d>${t}</d>`, symbol: (k, t) => `<${k}>${t}</${k}>`, path: (p, link = true, shown = p) => (link ? `<a ${p}>${shown}</a>` : `<p>${shown}</p>`) };
  const lines = renderResult([gone("a.ts"), gone("b.png", "submodule")], 0, "", colored, { ...view, width: 80 }).split("\n");
  assert.equal(lines.at(-1), "<deleted>✕</deleted> deleted <p>a.ts</p><d>, </d><p>b.png</p><d> (submodule)</d>");
});

test("a folder deleted whole is its name and its file count, among the deleted files", () => {
  const folder: Change = { path: "docs", status: "deleted", added: 0, removed: 0, files: 12 };
  assert.equal(renderResult([folder, gone("a.ts")], 0, "", fitting, { ...view, width: 80 }), "\n✕ deleted docs/ (12 files), a.ts");
  assert.equal(renderResult([{ ...folder, files: 1 }], 0, "", fitting, view), "\n✕ deleted docs/ (1 file)");
  const colored: Style = { ...fitting, dim: (t) => `<d>${t}</d>`, symbol: (k, t) => `<${k}>${t}</${k}>` };
  assert.ok(renderResult([folder], 0, "", colored, view).endsWith("docs/<d> (12 files)</d>"));
});

test("the preview lengths come from the view, for diffs and for output separately", () => {
  const diff = Array.from({ length: 8 }, (_, i) => `+${i + 1} line`).join("\n");
  const lines = (v: View) => renderResult([change("a.ts", diff, "added")], 0, "1\n2\n3\n4\n5\n6\n7\n", style, v).split("\n");
  const changed = (rows: string[]) => rows.filter((l) => /^[│┊] \+/.test(l)).length;
  const printed = (rows: string[]) => rows.filter((l) => /^[│┊] \d/.test(l)).length;
  // The defaults, when the view says nothing: five rows each
  assert.equal(changed(lines(view)), DIFF_PREVIEW_LINES);
  assert.equal(printed(lines(view)), 5);
  // Each its own
  const custom = lines({ ...view, diffPreviewLines: 3, outputPreviewLines: 4 });
  assert.equal(changed(custom), 3);
  assert.equal(printed(custom), 4);
  assert.deepEqual(counts(renderBlocks([change("a.ts", diff, "added")], 0, "1\n2\n3\n4\n5\n6\n7\n", style, { ...sided, diffPreviewLines: 3, outputPreviewLines: 4 })), ["+5 lines", "+3 lines"]);
  // A limit that the content fits: nothing to open
  const roomy = lines({ ...view, diffPreviewLines: 20, outputPreviewLines: 20 });
  assert.ok(!roomy.some((l) => l.startsWith("┊")));
  // The fewest is two rows, whatever is asked
  const least = lines({ ...view, diffPreviewLines: 0, outputPreviewLines: 1 });
  assert.equal(changed(least), 2);
  assert.equal(printed(least), 2);
});

test("a cut item keeps the limit's rows, or one fewer so that its notice hides at least two lines", () => {
  const out = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n");
  const rows = (n: number, limit: number) => renderResult([], 0, out(n), style, { ...view, outputPreviewLines: limit }).split("\n").slice(2);
  // Fits the limit: all of it, no notice
  assert.deepEqual(rows(3, 3), ["│ l1", "│ l2", "│ l3"]);
  // One over: not 3 lines and "1 more" but 2 lines, the second with the notice that hides 2
  assert.deepEqual(rows(4, 3), ["│ l1", "┊ l2 ..."]);
  // Two over or more: the limit's rows
  assert.deepEqual(rows(5, 3), ["│ l1", "│ l2", "┊ l3 ..."]);
  assert.deepEqual(rows(9, 3), ["│ l1", "│ l2", "┊ l3 ..."]);
  // A notice never hides fewer than two lines, and the rows never go over the limit
  for (const limit of [2, 3, 5, 8]) {
    for (const n of [limit + 1, limit + 2, limit + 9]) {
      const shown = rows(n, limit);
      assert.ok(shown.length <= limit, `${n} lines at ${limit}`);
      const [more] = counts(renderBlocks([], 0, out(n), style, { ...sided, outputPreviewLines: limit }));
      assert.ok(Number(more.match(/\+(\d+) lines$/)![1]) >= 2, `${n} lines at ${limit}`);
    }
  }

  // A diff the same: whole if it fits, else its changed lines, the last with the notice
  const diff = (n: number) => Array.from({ length: n }, (_, i) => `+${i + 1} x`).join("\n");
  const added = (n: number) => renderResult([change("a.ts", diff(n), "added")], 0, "", style, { ...view, diffPreviewLines: 4 }).split("\n");
  assert.equal(added(4).filter((l) => /^[│┊] \+/.test(l)).length, 4);
  assert.ok(!added(4).some((l) => l.startsWith("┊")) && added(4)[1].startsWith("+ created"));
  assert.equal(added(5).filter((l) => /^[│┊] \+/.test(l)).length, 3);
  assert.ok(added(5).includes("┊ +3 x ..."));
  assert.ok(added(9).includes("┊ +4 x ..."));

  // A script too: rows counted as written, joined rows by what they hide
  const script = (text: Command[], limit: number) => commandText(text, { ...view, commandPreviewLines: limit });
  assert.equal(script(cmds("a", "b", "c"), 3), "$ a\n│ b\n│ c");
  assert.equal(script(cmds("a", "b", "c", "d"), 3), "$ a\n┊ b ...");
  assert.equal(script(cmds("a", "b", "c\nd"), 3), "$ a\n┊ b ...");
  assert.equal(script(cmds("a", "b", "c\nd\ne"), 4), "$ a\n│ b\n┊ c ⏎ d ⏎ e ...");
});

test("the prompt is the first row of the script, in its own style", () => {
  const colored: Style = { ...style, prompt: (t) => `<p>${t}</p>`, dim: (t) => `<d>${t}</d>` };
  assert.deepEqual(commandText(cmds("a", "b"), view, colored).split("\n"), ["<p>$</p> a", "<d>│</d> b"]);
  // With something to open it is still the first row, and still not lit, the rest are behind the bar
  assert.deepEqual(commandText(cmds("cat <<EOF\nx\nEOF", "b"), { ...view, commandPreviewLines: 3 }, colored).split("\n"), ["<p>$</p> cat <<EOF <d>⏎</d> x <d>⏎</d> EOF", "<d>┊</d> b <d>...</d>"]);
});

test("the first line of every command is bold, the rest of its lines regular", () => {
  const tagged: Style = { ...style, command: (t) => `<b>${t}</b>`, commandBody: (t) => `<r>${t}</r>`, dim: (t) => `<d>${t}</d>` };
  const plain = commandText(cmds("a\nb", "c"), view, tagged).split("\n");
  assert.deepEqual(plain, ["<d>$</d> <b>a</b>", "<d>│</d> <r>b</r>", "<d>│</d> <b>c</b>"]);
  assert.deepEqual(commandText(cmds("a\nb", "c"), { ...view, isOpen: () => true, commandPreviewLines: 1 }, tagged).split("\n").slice(0, 3), plain);
  // Joined into a row: the first line bold, the others regular, the ⏎ dim
  assert.equal(commandText(cmds("a\nb\nc"), { ...view, commandPreviewLines: 1 }, tagged).split("\n")[0], "<d>$</d> <b>a </b><d>⏎</d><r> b </r><d>⏎</d><r> c</r> <d>...</d>");
  // Without a body style the commands' own is used
  assert.deepEqual(commandText(cmds("a\nb"), view, { ...tagged, commandBody: undefined }).split("\n"), ["<d>$</d> <b>a</b>", "<d>│</d> <b>b</b>"]);
});

test("a diff and a script count the lines that opening shows", () => {
  // A diff: its stored lines, less the changed ones that are shown. The context, and any more changes
  const diff = [" 1 a", "-2 b", "+2 c", " 3 d", " 4 e", "    ...", " 9 f", "-10 g", "+10 h", " 11 i"].join("\n");
  assert.ok(renderResult([change("a.ts", diff)], 0, "", style, view).endsWith("┊ +10 h ..."));
  // A script: the rows it has as written, less the rows shown
  assert.deepEqual(scriptBlock(cmds("a", "b\nc\nd", "e"), style, { ...sided, commandPreviewLines: 3 }).sidebar?.bottom, ["+2 lines"]);
  // Only cut: nothing to count, so no notice, just the cut row
  const fitting: Style = { ...style, fit: (t, max) => (t.length <= max ? { text: t, truncated: false } : { text: t.slice(0, max - 3) + "...", truncated: true }) };
  const cutOnly = commandText(cmds("x".repeat(100)), { ...view, width: 40 }, fitting);
  assert.ok(cutOnly.endsWith("...") && !cutOnly.includes("┊"), cutOnly);
  assert.deepEqual(scriptBlock(cmds("x".repeat(100)), fitting, { ...sided, width: 40, sidebarWidth: undefined }).sidebar, undefined);
});

test("the defaults are 3 rows for the script and the output, 5 for a diff", () => {
  const bare: View = { isOpen: () => false };
  // 6 commands: 3 rows, the last with the notice
  assert.equal(commandText(cmds("a", "b", "c", "d", "e", "f"), bare), "$ a\n│ b\n┊ c ...");
  // 3 fit as they are, 4 are cut to 2 and the notice that hides 2
  assert.equal(commandText(cmds("a", "b", "c"), bare), "$ a\n│ b\n│ c");
  assert.equal(commandText(cmds("a", "b", "c", "d"), bare), "$ a\n┊ b ...");
  const out = (n: number) => renderResult([], 0, Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n"), style, bare).split("\n").slice(2);
  assert.deepEqual(out(3), ["│ l1", "│ l2", "│ l3"]);
  assert.deepEqual(out(9), ["│ l1", "│ l2", "┊ l3 ..."]);
  const diff = (n: number) => renderResult([change("a.ts", Array.from({ length: n }, (_, i) => `+${i + 1} x`).join("\n"), "added")], 0, "", style, bare).split("\n");
  assert.equal(diff(5).filter((l) => /^[│┊] \+/.test(l)).length, 5);
  assert.equal(diff(9).filter((l) => /^[│┊] \+/.test(l)).length, 5);
});


test("the key hint is a line of its own, right-aligned one column in from the edge, dim and italic", () => {
  const tagged: Style = { ...style, notice: (t) => `<i>${t}</i>` };
  const text = "Ctrl+O: expand/collapse all";
  const item = hintBlock(text, tagged, { ...view, width: 50, measure: textWidth });
  assert.equal(item.lines.length, 1);
  assert.equal(item.lines[0], " ".repeat(50 - 1 - text.length) + `<i>${text}</i>`);
  assert.equal(item.expandable, false);
  // Without a width it is the text alone
  assert.equal(hintBlock(text, style, view).lines[0], text);
});
