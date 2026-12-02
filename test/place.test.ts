/** Run: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "../extensions/bash-diff/parse.ts";
import { placeItem } from "../extensions/bash-diff/place.ts";
import { renderBlocks, scriptBlock, sidebarColumns, sidebarWidthFor, writingBlock, type Block, type Change, type Item, type Style, type View } from "../extensions/bash-diff/render.ts";
import type { Measure } from "../extensions/bash-diff/wrap.ts";

const style: Style = { dim: (t) => t, command: (t) => t, verb: (t) => t, output: (t) => t, heading: (t) => t };
// Rows are as wide as their characters, tags excluded, so that a row's width can be checked
// (and the escape codes that wrapping adds to the end of a row)
const visible = (t: string) => t.replace(/<[^>]*>|\x1b\[[0-9;]*m/g, "");
const textWidth = (t: string) => [...visible(t)].length;
const measure: Measure = { width: textWidth, slice: (t, start, length) => [...visible(t)].slice(start, start + length).join("") };

// A row 60 wide with a sidebar text of 12 columns: the main column has 60 - 13 = 47
const WIDTH = 60;
const MAIN = WIDTH - sidebarColumns(12);
const wide: View = { isOpen: () => false, commandPreviewLines: 3, outputPreviewLines: 5, width: WIDTH, sidebarWidth: 12, measure: textWidth, took: "Took 0.5s" };

const cmds = (...commands: Array<string | [string, Command["connector"]]>): Command[] =>
  commands.map((c) => (typeof c === "string" ? { text: c, connector: "" } : { text: c[0], connector: c[1] }));
const placed = (item: Item, width = WIDTH) => placeItem(item, width, measure).map((row) => visible(row).trimEnd());
/** A row as it is placed: the main column padded, the gap, the sidebar's text right-aligned in its column. */
const row = (main: string, text = "") => (text ? main.padEnd(MAIN) + text.padStart(12) : main);
const items = (blocks: Block[]) => blocks.flatMap((b) => (b.kind === "item" ? [b] : []));
const long = Array.from({ length: 9 }, (_, i) => `+${i + 1} x`).join("\n");
const change = (path: string, diff: string, status: Change["status"] = "added"): Change => ({ path, status, added: 9, removed: 0, diff });
const out7 = "1\n2\n3\n4\n5\n6\n7\n";

test("the script's sidebar: how long it took from the top, how many lines are left out at the bottom", () => {
  const rows = placed(scriptBlock(cmds("a", "b", "c", "d", "e"), style, wide));
  assert.deepEqual(rows, [row("$ a", "Took 0.5s"), row("│ b"), row("┊ c ...", "+2 lines")]);
});

test("a cut item has its count at the bottom, and no divider: the sidebar is its text alone", () => {
  const [output] = items(renderBlocks([], 0, out7, style, wide));
  assert.deepEqual(placed(output), [row("▶ output"), row("│ 1"), row("│ 2"), row("│ 3"), row("│ 4"), row("┊ 5 ...", "+2 lines")]);
  const [diff] = items(renderBlocks([change("a.ts", long)], 0, "", style, wide));
  assert.deepEqual([placed(diff)[0], placed(diff).at(-1)], [row("▶ created a.ts +9"), row("┊ +5 x ...", "+4 lines")]);
});

test("an item with nothing to say in its sidebar takes the whole row", () => {
  // Open, nothing is left out
  const [opened] = items(renderBlocks([], 0, out7, style, { ...wide, isOpen: () => true }));
  assert.equal(opened.sidebar, undefined);
  assert.deepEqual(placed(opened).slice(0, 2), ["▼ output", "│ 1"]);
  // Nothing cut: a short output, a diff that fits, a move
  assert.equal(items(renderBlocks([], 0, "hi", style, wide))[0].sidebar, undefined);
  const [fits, moved] = items(renderBlocks([change("a.ts", "+1 x"), { path: "b.ts", from: "a.ts", status: "moved", added: 0, removed: 0 }], 0, "", style, wide));
  assert.deepEqual([fits.sidebar, moved.sidebar], [undefined, undefined]);
  // A long line is wrapped to the whole row, not the main column
  const text = "x".repeat(WIDTH - 4);
  assert.deepEqual(placed(items(renderBlocks([], 0, text, style, wide))[0]).slice(1), [`│ ${text}`]);
  // The script, with the duration unknown and nothing left out
  assert.equal(scriptBlock(cmds("a", "b"), style, { ...wide, took: undefined }).sidebar, undefined);
});

test("a script that is cut has the sidebar only if rows are left out, and is cut to the room it leaves", () => {
  const fitting: Style = { ...style, fit: (t, max) => (textWidth(t) <= max ? { text: t, truncated: false } : { text: t.slice(0, Math.max(0, max - 3)) + "...", truncated: true }) };
  const longOne = cmds("echo " + "x".repeat(80));
  // Only cut for the width: no rows left out, nothing to say, so the row is cut at the whole row
  const view = { ...wide, took: undefined };
  const cut = scriptBlock(longOne, fitting, view);
  assert.equal(cut.sidebar, undefined);
  assert.equal(textWidth(cut.lines[0]), WIDTH - 1);
  // Rows left out: the sidebar, and the rows are cut to the main column
  const some = scriptBlock([...longOne, ...cmds("a", "b", "c", "d")], fitting, view);
  assert.deepEqual(some.sidebar?.bottom, ["+2 lines"]);
  assert.ok(textWidth(some.lines[0]) <= MAIN);
  // With the duration it has one either way
  assert.equal(textWidth(scriptBlock(longOne, fitting, wide).lines[0]) <= MAIN, true);
});

test("a script of one row has room for one top line, and the count if it is cut", () => {
  assert.deepEqual(placed(scriptBlock(cmds("ls"), style, wide)), [row("$ ls", "Took 0.5s")]);
  // Collapsed to one row, with the count at the bottom of it: the count is what is kept
  const one = scriptBlock(cmds("cat <<EOF\nx\ny\nEOF"), style, { ...wide, commandPreviewLines: 2 });
  assert.deepEqual(placed(one), [row("$ cat <<EOF ⏎ x ⏎ y ⏎ EOF ...", "+3 lines")]);
  // No duration (still running, an old call) and nothing left out: no sidebar
  assert.equal(scriptBlock(cmds("ls"), style, { ...wide, took: undefined }).sidebar, undefined);
});

test("the main column wraps to avoid the sidebar, whose text runs along the rows of the item", () => {
  const text = "echo " + "word ".repeat(14) + "end";
  const script = scriptBlock(cmds(text, "b", "c", "d"), style, { ...wide, isOpen: () => true, commandPreviewLines: 2 });
  const rows = placed(script);
  assert.ok(rows.length > 4);
  assert.ok(rows.every((r) => r.slice(0, MAIN).length <= MAIN && textWidth(r) <= WIDTH - 1));
  // The text is not lost to the wrapping, and the duration is on the first row
  assert.equal(rows.map((r) => r.slice(2, MAIN).trim()).join(" ").replace(/\s+/g, " ").startsWith("echo word word"), true);
  assert.ok(rows[0].endsWith("Took 0.5s"));
  // Open, nothing is left out: no count
  assert.ok(!rows.some((r) => r.includes("lines")));
});

test("the bottom lines are kept before the top ones when there are fewer rows than lines", () => {
  const item: Item = { kind: "item", id: "x", lines: ["$ a", "│ b"], expandable: false, sidebar: { width: 12, top: ["one", "two", "three"], bottom: ["below"] } };
  assert.deepEqual(placed(item), [row("$ a", "one"), row("│ b", "below")]);
});

test("a text wider than the sidebar is cut to it", () => {
  const item: Item = { kind: "item", id: "x", lines: ["$ a"], expandable: false, sidebar: { width: 10, top: ["Took 99m 59s too long"], bottom: [] } };
  assert.ok(placed(item, 40)[0].endsWith(" Took 99..."));
});

test("every sidebar is as wide, and the reads and the deleted files have none", () => {
  const blocks = renderBlocks(
    [change("a.ts", long), change("b.ts", "+1 x"), { path: "gone.ts", status: "deleted", added: 0, removed: 0 }],
    4,
    out7,
    style,
    wide,
    [{ path: "README.md" }],
  );
  assert.deepEqual(items(blocks).map((item) => [item.id, item.sidebar?.width]), [["file:a.ts", 12], ["file:b.ts", undefined], ["deleted", undefined], ["omitted", undefined], ["reads", undefined], ["output", 12]]);
  assert.equal(scriptBlock(cmds("ls"), style, wide).sidebar?.width, 12);
});

test("only the bottom line lights up with the item, with its markers and bars", () => {
  const tagged: Style = { ...style, dim: (t) => `<d>${t}</d>`, hot: (t) => `<hot>${t}</hot>`, notice: (t, hot) => (hot ? `<N-hot>${t}</N-hot>` : `<N>${t}</N>`) };
  const script = (hovered: boolean) => scriptBlock(cmds("a", "b", "c", "d"), tagged, { ...wide, isHovered: () => hovered }).sidebar!;
  assert.deepEqual(script(false), { width: 12, top: ["<N>Took 0.5s</N>"], bottom: ["<N>+2 lines</N>"] });
  assert.deepEqual(script(true), { width: 12, top: ["<N>Took 0.5s</N>"], bottom: ["<N-hot>+2 lines</N-hot>"] });
  // The same for a diff and the output
  const [diff, out] = items(renderBlocks([change("a.ts", long)], 0, out7, tagged, { ...wide, isHovered: () => true }));
  assert.deepEqual([diff.sidebar?.bottom, out.sidebar?.bottom], [["<N-hot>+4 lines</N-hot>"], ["<N-hot>+2 lines</N-hot>"]]);
});

test("there is no sidebar without a width, or where the main column would be left too narrow", () => {
  assert.equal(scriptBlock(cmds("ls"), style, { ...wide, width: undefined }).sidebar, undefined);
  assert.equal(scriptBlock(cmds("ls"), style, { ...wide, sidebarWidth: undefined }).sidebar, undefined);
  // 24 columns for the main column are needed: at 37 it has them, at 36 it hasn't
  assert.ok(scriptBlock(cmds("ls"), style, { ...wide, width: 37 }).sidebar);
  assert.equal(scriptBlock(cmds("ls"), style, { ...wide, width: 36 }).sidebar, undefined);
  assert.deepEqual(placed(scriptBlock(cmds("ls"), style, { ...wide, width: 30 }), 30), ["$ ls"]);
});

test("while the arguments are written the call is the command alone", () => {
  const item = writingBlock("echo a\n  b", style);
  assert.deepEqual(placed(item), ["$ echo a", "│   b"]);
  assert.equal(item.sidebar, undefined);
});

test("the sidebar is as wide as the widest count or duration it can hold", () => {
  assert.equal(sidebarWidthFor(textWidth), 12);
  assert.equal(sidebarWidthFor((t) => t.length * 3), 20);
});

test("tabs and carriage returns are written as they are drawn, so the rows stay in their columns", () => {
  const out = "a\n\tb\tc\r\nd\ne\nf\ng\nh\n";
  const [item] = items(renderBlocks([], 0, out, style, wide));
  const rows = placed(item);
  assert.ok(rows.every((r) => !r.includes("\t") && !r.includes("\r") && textWidth(r) <= WIDTH));
  assert.ok(rows.some((r) => r.startsWith("│    b   c")));
  assert.ok(rows.at(-1)!.endsWith("+2 lines"));
});

test("whatever the width, a row is never wider than the row, and the sidebar's text ends at one column", () => {
  const scripts = [cmds("ls"), cmds("echo " + "x".repeat(80)), cmds("a", "b\nc\nd", "e", "f", "g"), cmds("echo " + "word ".repeat(30), "x")];
  const fitting: Style = { ...style, fit: (t, max) => (textWidth(t) <= max ? { text: t, truncated: false } : { text: t.slice(0, Math.max(0, max - 3)) + "...", truncated: true }) };
  const out = Array.from({ length: 12 }, (_, i) => `line ${i} ${"y".repeat(i * 9)}`).join("\n");
  for (let width = 24; width <= 120; width++) {
    for (const isOpen of [false, true]) {
      const view: View = { ...wide, width, isOpen: () => isOpen };
      const all: Item[] = [
        ...scripts.map((commands) => scriptBlock(commands, fitting, view)),
        ...items(renderBlocks([change("a.ts", long + "\n+10 " + "z".repeat(100))], 0, out, fitting, view)),
      ];
      for (const item of all) {
        const rows = placeItem(item, width, measure).map(visible);
        for (const r of rows) {
          assert.ok(textWidth(r) <= width, `width ${width}: ${JSON.stringify(r)}`);
          // The sidebar's text ends one column short of the edge, where it is
          if (item.sidebar && /(lines|s)$/.test(r.trimEnd())) assert.equal(r.trimEnd().length, width - 1, `width ${width}: ${JSON.stringify(r)}`);
        }
      }
    }
  }
});
