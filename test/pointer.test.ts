/** Run: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";
import { FOCUS_OUT, parseMouse, pointerLeft, watchInput } from "../extensions/bash-diff/pointer.ts";

const move = (x: number, y: number, button = 35) => `\x1b[<${button};${x + 1};${y + 1}M`;
const rows = { top: 10, bottom: 14 };

test("a mouse sequence is a zero-based position", () => {
  assert.deepEqual(parseMouse("\x1b[<35;5;12M"), { x: 4, y: 11, wheel: false });
  assert.deepEqual(parseMouse("\x1b[<0;1;1m"), { x: 0, y: 0, wheel: false }); // a release
  assert.equal(parseMouse("\x1b[<64;5;5M")?.wheel, true);
  assert.equal(parseMouse("\x1b[<65;5;5M")?.wheel, true);
  for (const other of ["a", "\x1b[A", "\x1b[O", "\x1b[<35;5;12", "\x1b[<x;1;1M", ""]) assert.equal(parseMouse(other), undefined, other);
});

test("the pointer is still on the item while it is inside its rows, away from the sides", () => {
  for (const y of [10, 11, 13]) assert.equal(pointerLeft(move(40, y), rows, 100), false, `row ${y}`);
  // Clicks and releases are positions too
  assert.equal(pointerLeft(move(40, 12, 0), rows, 100), false);
  // Keys and anything that isn't a mouse sequence say nothing about the pointer
  for (const data of ["a", "\x1b[A", "\x1b[200~paste", "\x1b[I"]) assert.equal(pointerLeft(data, rows, 100), false, JSON.stringify(data));
});

test("it left: a position outside the rows, however far it skipped", () => {
  assert.equal(pointerLeft(move(40, 9), rows, 100), true); // just above
  assert.equal(pointerLeft(move(40, 14), rows, 100), true); // just below: bottom is excluded
  assert.equal(pointerLeft(move(40, 0), rows, 100), true); // the top of the screen
  assert.equal(pointerLeft(move(40, 55), rows, 100), true);
});

test("it left: the edge columns, a wheel turn, the window losing focus", () => {
  assert.equal(pointerLeft(move(0, 12), rows, 100), true);
  assert.equal(pointerLeft(move(99, 12), rows, 100), true);
  assert.equal(pointerLeft(move(98, 12), rows, 100), false);
  // The width unknown: only the first column is known to be the edge
  assert.equal(pointerLeft(move(99, 12), rows, undefined), false);
  assert.equal(pointerLeft(move(0, 12), rows, undefined), true);
  assert.equal(pointerLeft(move(40, 12, 64), rows, 100), true);
  assert.equal(pointerLeft(FOCUS_OUT, rows, 100), true);
});

test("the input is watched on the way to the TUI, and passed on untouched", () => {
  const seen: string[] = [];
  const reached: string[] = [];
  const tui = { handleTerminalInput(data: string) { reached.push(data); return "result"; } };
  const original = tui.handleTerminalInput;
  const stop = watchInput(tui, (data) => seen.push(data));
  assert.equal(tui.handleTerminalInput("a"), "result"); // what the TUI returns still does
  tui.handleTerminalInput(move(1, 2));
  assert.deepEqual(seen, ["a", move(1, 2)]);
  assert.deepEqual(reached, ["a", move(1, 2)]);
  // `this` is the TUI for the original
  const self = { me: "tui", seenThis: undefined as unknown, handleTerminalInput(this: any) { this.seenThis = this.me; } };
  watchInput(self, () => {});
  self.handleTerminalInput();
  assert.equal(self.seenThis, "tui");
  stop();
  assert.equal(tui.handleTerminalInput, original);
  tui.handleTerminalInput("b");
  assert.deepEqual(seen, ["a", move(1, 2)]); // no longer watched
  assert.equal(reached.at(-1), "b");
});

test("watching never costs input: a watcher that throws, a TUI without the method, a later wrapper", () => {
  const reached: string[] = [];
  const tui = { handleTerminalInput: (data: string) => void reached.push(data) };
  watchInput(tui, () => {
    throw new Error("boom");
  });
  tui.handleTerminalInput("x");
  assert.deepEqual(reached, ["x"]);
  // Nothing to wrap: nothing happens, and stopping is harmless
  const bare: { handleTerminalInput?: unknown } = {};
  const stop = watchInput(bare, () => {});
  assert.equal(bare.handleTerminalInput, undefined);
  stop();
  // Someone wrapped it after us: undoing ours leaves theirs in place
  const other = { handleTerminalInput: (data: string) => void data };
  const undo = watchInput(other, () => {});
  const theirs = (data: string) => void data;
  other.handleTerminalInput = theirs;
  undo();
  assert.equal(other.handleTerminalInput, theirs);
});
