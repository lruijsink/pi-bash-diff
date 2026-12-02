/** Run: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";
import { END_STYLES, fitText, splitPrefix, wrapLine, type Measure } from "../extensions/bash-diff/wrap.ts";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** Columns are characters. Slicing keeps the escape codes of the part it starts in, like pi's. */
const measure: Measure = {
  width: (s) => [...strip(s)].length,
  slice: (s, start, length) => [...strip(s)].slice(start, start + length).join(""),
};

const bar = "\x1b[2m│\x1b[22;39m";

test("a line that fits is one row, unchanged", () => {
  assert.deepEqual(wrapLine("│ short", 20, measure), ["│ short"]);
  assert.deepEqual(wrapLine("plain", 20, measure), ["plain"]);
});

test("a word too long for a row is cut at the exact column, every row has the bar", () => {
  const rows = wrapLine("│ " + "abcdefghij".repeat(3), 12, measure);
  // 12 columns: the bar, a space and 10 columns of content per row
  assert.deepEqual(rows.map((r) => strip(r)), ["│ abcdefghij", "│ abcdefghij", "│ abcdefghij"]);
});

test("a row breaks after the last whitespace that fits, when there is one", () => {
  const rows = wrapLine("│ hello wonderful world", 12, measure).map(strip);
  // The trailing space stays on its row: nothing is dropped
  assert.deepEqual(rows, ["│ hello ", "│ wonderful ", "│ world"]);
});

test("a long word after short ones is cut where the room runs out", () => {
  // "see " breaks off, the path is longer than a row, so it is cut at the column
  const rows = wrapLine("│ see /actuator/prometheus/metrics", 14, measure).map(strip);
  assert.deepEqual(rows, ["│ see ", "│ /actuator/pr", "│ ometheus/met", "│ rics"]);
});

test("indentation is not a place to break, so no row is only whitespace", () => {
  const rows = wrapLine("│ " + " ".repeat(4) + "x".repeat(20), 12, measure).map(strip);
  for (const row of rows) assert.ok(row.slice(2).trim() !== "", JSON.stringify(row));
  assert.equal(rows.map((r) => r.slice(2)).join(""), " ".repeat(4) + "x".repeat(20));
});

test("a cut that lands exactly between words is kept", () => {
  // 10 columns of content: "aaaa bbbb " ends on the space, the next row starts with a word
  const rows = wrapLine("│ aaaa bbbb cccc", 12, measure).map(strip);
  assert.deepEqual(rows, ["│ aaaa bbbb ", "│ cccc"]);
});

test("the styled bar is repeated, with its escape codes", () => {
  const rows = wrapLine(`${bar} ${"x".repeat(30)}`, 12, measure);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.ok(row.startsWith(`${bar} `), row);
});

test("a header wraps with spaces under its text, after the marker", () => {
  const rows = wrapLine("▶ " + "word ".repeat(8).trim(), 14, measure).map(strip);
  assert.equal(rows[0], "▶ word word ");
  for (const row of rows.slice(1)) assert.ok(row.startsWith("  "), row);
  assert.equal(rows.map((r) => r.slice(2)).join(""), "word ".repeat(8).trim());
});

test("the text of an open header wraps behind the bar, in the marker's color", () => {
  const dim = (t: string) => `\x1b[2m${t}\x1b[22;39m`;
  const rows = wrapLine(`${dim("▼")} ${"word ".repeat(8).trim()}`, 14, measure);
  assert.ok(strip(rows[0]).startsWith("▼ word "));
  for (const row of rows.slice(1)) assert.ok(row.startsWith(`${dim("│")} `), row);
  assert.equal(rows.map((r) => strip(r).slice(2)).join(""), "word ".repeat(8).trim());
  // A collapsed or symbol header keeps spaces
  assert.ok(wrapLine("▶ " + "word ".repeat(8).trim(), 14, measure).slice(1).every((r) => r.startsWith("  ")));
});

test("every character is kept, in order", () => {
  const content = "The quick brown fox jumps over the lazy dog, 0123456789.";
  for (const width of [8, 11, 20, 33]) {
    const rows = wrapLine(`│ ${content}`, width, measure).map(strip);
    assert.equal(rows.map((r) => r.slice(2)).join(""), content, `width ${width}`);
    for (const row of rows) assert.ok([...row].length <= width, `${row} at ${width}`);
  }
});

test("rows cut in the middle end their styles, the last row does not add anything", () => {
  const rows = wrapLine(`${bar} \x1b[31m${"r".repeat(30)}\x1b[39m`, 12, measure);
  assert.ok(rows[0].endsWith(END_STYLES));
  assert.ok(!rows.at(-1)!.endsWith(END_STYLES));
  // Inverse video, the changed words of a diff, is ended too
  assert.ok(END_STYLES.includes("27"));
});

test("prefixes are told apart", () => {
  assert.deepEqual(splitPrefix("│ text"), { first: "│ ", rest: "│ ", content: "text" });
  assert.deepEqual(splitPrefix("│"), { first: "│", rest: "│", content: "" });
  assert.deepEqual(splitPrefix("▼ cmd"), { first: "▼ ", rest: "│ ", content: "cmd" });
  assert.deepEqual(splitPrefix("▶ cmd"), { first: "▶ ", rest: "  ", content: "cmd" });
  assert.deepEqual(splitPrefix("+ created f"), { first: "+ ", rest: "  ", content: "created f" });
  assert.deepEqual(splitPrefix("plain text"), { first: "", rest: "", content: "plain text" });
  // The prefix is found behind escape codes too
  const styled = splitPrefix(`${bar} text`);
  assert.equal(styled.first, `${bar} `);
  assert.equal(styled.content, "text");
});

test("a row too narrow for any content is left alone", () => {
  assert.deepEqual(wrapLine("│ abcdefgh", 3, measure), ["│ abcdefgh"]);
});

test("a notice with the dotted bar wraps like content, under the same bar", () => {
  assert.deepEqual(splitPrefix("┊ rm a b && ...  3 more lines"), { first: "┊ ", rest: "┊ ", content: "rm a b && ...  3 more lines" });
  const rows = wrapLine("┊ rm TEST.md AGENTS.md && ...  30 more lines", 20, measure).map(strip);
  assert.ok(rows.length > 1 && rows.every((r) => r.startsWith("┊ ")), rows.join("|"));
});

test("a wrapped command prompt continues behind the bar it is given, not under the text", () => {
  const rows = wrapLine("$ " + "word ".repeat(8).trim(), 14, measure, bar).map(strip);
  assert.equal(rows[0], "$ word word ");
  for (const row of rows.slice(1)) assert.ok(row.startsWith("│ "), row);
  assert.equal(rows.map((r) => r.slice(2)).join(""), "word ".repeat(8).trim());
  // The bar keeps its style
  assert.ok(wrapLine("$ " + "x".repeat(30), 14, measure, bar).slice(1).every((r) => r.startsWith(`${bar} `)));
  // Without one, spaces as for any marker
  assert.ok(wrapLine("$ " + "x".repeat(30), 14, measure).slice(1).every((r) => r.startsWith("  ")));
  assert.deepEqual(splitPrefix("$ cmd", "│"), { first: "$ ", rest: "│ ", content: "cmd" });
});

test("fitText cuts to the width with an ellipsis, and ends the styles a cut leaves open", () => {
  assert.deepEqual(fitText("short", 10, measure), { text: "short", truncated: false });
  assert.deepEqual(fitText("abcdefghij", 8, measure), { text: "abcde...", truncated: true });
  // Plain text has nothing to end
  assert.ok(!fitText("abcdefghij", 8, measure).text.includes("\x1b"));
  // Styled: the styles are ended before the ellipsis. The test measure drops the escape codes when
  // slicing, so give it one that keeps them
  const keeping: Measure = {
    width: (s) => [...strip(s)].length,
    slice: (s, start, length) => {
      let out = "";
      let col = 0;
      for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
        if (part.startsWith("\x1b")) out += part;
        else for (const ch of part) if (col++ >= start && col <= start + length) out += ch;
      }
      return out;
    },
  };
  const cut = fitText("\x1b[7mhighlighted words here\x1b[27m", 10, keeping);
  assert.equal(cut.truncated, true);
  assert.ok(cut.text.endsWith(`${END_STYLES}...`), JSON.stringify(cut.text));
});
