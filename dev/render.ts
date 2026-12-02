/**
 * Render a bash call through pi's real tool-row component, headless. The fast loop for the look:
 *
 *   node dev/render.ts '<command>' [output] [flags]
 *   node dev/render.ts 'cat a.md && rm b.md' "$(cat a.md)"
 *
 * Without [output] the command is run for real, in the current directory, through the tool's own
 * `execute`, so the snapshot and its diffs are real. Use a scratch git repository, since the command
 * executes. With [output] nothing runs and that text is the result.
 *
 * Flags:
 *   --width=N            the width of the row (default 80)
 *   --expanded           pi's global expanded mode (ctrl+O): every item open
 *   --error              with [output], report the call as failed
 *   --click[=N]          a click on the Nth row that has a `+N lines` sidebar count (default the first)
 *   --click-line=TEXT    a click on the first line containing TEXT ("" for a blank line)
 *   --hover-line=A[,B..] the pointer over the first line containing each text, in turn
 *   --hover-y=A[,B..]    the pointer over rows by number (0 is the first row), for rows with no text
 *   --raw=X,Y[;X,Y..]    raw pointer input at screen positions, after the hovers: what the terminal sends
 *                        when the pointer moves (see pointer.ts), which clears a highlight it left
 *   --writing            the call while its arguments are still being written (no result)
 *   --running            the call while the command runs: only the command is shown, no output yet
 *   --fullscreen         pi's fullscreen mode (the default here is regular mode, which has the key hint line)
 *
 * The output keeps its colors. The theme has no text attributes here (bold, underline are absent),
 * so look at those in the TUI. Pipe through `sed` to see escape codes by name.
 */
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Pi's packages are not resolvable from here. Resolve them from the install, as pi does for extensions.
const install = join(homedir(), ".pi/agent/install");
const version = readFileSync(join(install, "current-version"), "utf8").trim();
const piRoot = join(install, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
registerHooks({
  resolve(specifier, context, next) {
    const pi = specifier.startsWith("@earendil-works/") || specifier === "typebox";
    return next(specifier, pi ? { ...context, parentURL: pathToFileURL(piRoot).href } : context);
  },
});

const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const [command, given] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!command) {
  console.error("usage: node dev/render.ts '<command>' [output] [--error] [--expanded] [--click[=N]] [--click-line=TEXT] [--hover-line=TEXT[,TEXT...]] [--width=80]");
  process.exit(2);
}
const width = Number(flags.find((f) => f.startsWith("--width="))?.slice(8) ?? 80);
const isError = flags.includes("--error"); // with a canned output, report it as a failed call
const expanded = flags.includes("--expanded"); // pi's global ctrl+O mode
const clickFlag = flags.find((f) => f === "--click" || f.startsWith("--click="));
const clickLine = flags.find((f) => f.startsWith("--click-line="))?.slice(13); // click the first line containing TEXT, "" for a blank line
const writing = flags.includes("--writing");
const running = flags.includes("--running");
const hoverLines = flags.find((f) => f.startsWith("--hover-line="))?.slice(13).split(","); // move the pointer onto the first line containing each TEXT, in turn
const rawPositions = flags.find((f) => f.startsWith("--raw="))?.slice(6).split(";").map((p) => p.split(",").map(Number)); // raw pointer input
const hoverRows = flags.find((f) => f.startsWith("--hover-y="))?.slice(10).split(",").map(Number); // ... or onto rows by number
const clickIndex = clickFlag?.includes("=") ? Number(clickFlag.slice(clickFlag.indexOf("=") + 1)) : 1; // --click=N: the Nth item to click

const { ToolExecutionComponent, initTheme } = await import(pathToFileURL(piRoot).href);
initTheme();
// The app's keybindings, which pi installs when it starts: the first row names the key that opens and
// closes things (`Ctrl+O`) as configured, and without them it has none to name
const { KeybindingsManager } = await import(pathToFileURL(join(piRoot, "../core/keybindings.js")).href);
const { setKeybindings } = await import("@earendil-works/pi-tui");
setKeybindings(KeybindingsManager.create());

// Capture what the extension registers: the renderers it resolves for bash, and its event handlers
const extension = (await import("../extensions/bash-diff/index.ts")).default;
let resolver: ((name: string, next: () => unknown) => any) | undefined;
// A real terminal has a width, which the pointer check uses to find the right-hand edge. Piped, it has none
process.stdout.columns ??= width;
const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
extension({ registerToolRenderer: (r: typeof resolver) => (resolver = r), on: (event: string, handler: (event: unknown, ctx: unknown) => void) => (handlers[event] = handler) } as any);
// Start a session as pi does, with a TUI that only has the method the extension wraps for raw input
const fakeTui = { mode: flags.includes("--fullscreen") ? "fullscreen" : "regular", handleTerminalInput(_data: string) {} };
handlers.session_start?.({}, { cwd: process.cwd(), mode: "tui", hasUI: false, isProjectTrusted: () => false, ui: { notify() {}, setWidget: (_key: string, factory?: (tui: unknown, theme: unknown) => unknown) => factory?.(fakeTui, {}) } });

// The stock tool, as pi registers it, and the renderers the extension resolves for it
const { createBashToolDefinition } = await import(pathToFileURL(piRoot).href);
const stock = createBashToolDefinition(process.cwd());
const tool = { ...stock, ...resolver!("bash", () => ({ renderCall: stock.renderCall, renderResult: stock.renderResult })) };

// Run the command through the stock tool, between the events the extension snapshots on, so that its
// details (the edit diffs) are real. A canned output skips the run. A failed command comes back with isError set.
let result: { content: Array<{ type: string; text: string }>; details?: unknown; isError: boolean; durationMs?: number };
if (given !== undefined) result = { content: [{ type: "text", text: given }], details: undefined, isError, durationMs: 500 };
else {
  const started = performance.now();
  const context = { cwd: process.cwd(), sessionManager: { getSessionId: () => "dev", getSessionFile: () => undefined } };
  try {
    await (handlers.tool_call as any)({ type: "tool_call", toolCallId: "call-1", toolName: "bash", input: { command } }, context);
    const run = await stock.execute("call-1", { command }, undefined, undefined, context);
    const patched = await (handlers.tool_result as any)({ type: "tool_result", toolCallId: "call-1", toolName: "bash", input: { command }, content: run.content, details: run.details, isError: false }, context);
    result = { ...run, ...patched, isError: (run as any).isError ?? false, durationMs: performance.now() - started };
  } catch (e: any) {
    result = { content: [{ type: "text", text: String(e?.message ?? e) }], details: undefined, isError: true, durationMs: performance.now() - started };
  }
  await (handlers.tool_execution_end as any)?.({ type: "tool_execution_end", toolCallId: "call-1", toolName: "bash" }, context);
}

const ui = { requestRender() {} } as any;
const row = new ToolExecutionComponent("bash", "call-1", { command }, {}, tool, ui, process.cwd());
row.setExpanded(expanded);
// The states of a call in progress: arguments being written, then the command running. Only what
// pi has done by then, so what is shown is what the extension shows at that point
if (!writing) {
  row.setArgsComplete();
  row.markExecutionStarted();
  if (running) row.updateResult({ ...result, details: undefined }, true);
  else row.updateResult(result, false);
}
let lines: readonly string[] = row.render(width);
const plain = (l: string) => l.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, "").trim();
if (hoverLines !== undefined || hoverRows !== undefined) {
  // A pointer position is a text to look for, or a row number
  const targets: Array<string | number> = [...(hoverLines ?? []), ...(hoverRows ?? [])];
  for (const target of targets) {
    const text = String(target);
    lines = row.render(width);
    const y = typeof target === "number" ? target : lines.findIndex((l, i) => i > 1 && plain(l).includes(text));
    const event = { type: "move", button: "none", x: 3, y, screenX: 3, screenY: y, width, height: lines.length, shift: false, alt: false, ctrl: false };
    row.handleMouse(event);
    console.error("pointer on line", y, `(${text})`);
  }
  lines = row.render(width);
  // Then raw pointer input, as the terminal sends it: 1-based column and row
  for (const [x, y] of rawPositions ?? []) {
    fakeTui.handleTerminalInput(`\x1b[<35;${x + 1};${y + 1}M`);
    console.error("raw pointer at", x, y);
  }
  if (rawPositions) lines = row.render(width);
} else if (clickLine !== undefined) {
  const strip = (l: string) => l.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, "").trim();
  const y = lines.findIndex((l, i) => i > 1 && (clickLine === "" ? strip(l) === "" : strip(l).includes(clickLine)));
  const event = { type: "click", button: "left", x: 3, y, screenX: 3, screenY: y, width, height: lines.length, shift: false, alt: false, ctrl: false };
  const result = row.handleMouse(event);
  console.error("click on line", y, "handled:", JSON.stringify(result !== undefined && (result as any).handled));
  lines = row.render(width);
} else if (clickFlag) {
  // Click the Nth row whose sidebar counts hidden lines (`+N lines`), which is a line of the item to open
  const matches = lines.flatMap((l, y) => (/\+\d+ lines?$/.test(plain(l)) ? [y] : []));
  const y = matches[clickIndex - 1];
  if (y === undefined) console.error("--click: nothing to click, no notice line");
  else {
    const event = { type: "click", button: "left", x: 3, y, screenX: 3, screenY: y, width, height: lines.length, shift: false, alt: false, ctrl: false };
    const result = row.handleMouse(event);
    console.error("click handled:", JSON.stringify(result !== undefined && (result as any).handled));
    lines = row.render(width);
  }
}
console.log(lines.join("\n"));
