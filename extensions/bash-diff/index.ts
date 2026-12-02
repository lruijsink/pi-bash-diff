/**
 * bash-diff: pi's built-in `bash`, shown as what it changed in the project. See DESIGN.md.
 *
 * The stock `bash` tool stays registered and runs as it is. The extension hooks in on either side of it:
 *
 * - `tool_call` and `tool_result` snapshot the project with git before and after the command
 *   (snapshot.ts) and store the difference in the result's `details`. The model never sees `details`,
 *   only the tool's `content`, and a saved session renders them again without the repository.
 * - `registerToolRenderer` draws the row (render.ts): the script, then the changes, the files read and
 *   the output. The script, diffs and output have a sidebar at the right edge when they have something
 *   to say there (how long it took, how many lines are not shown). Each part is a component that knows
 *   which item the pointer is over (`ItemRows`), so that a click, or a highlight, acts on one item only.
 *
 * Display only: the description, the schema, the execution and what the model gets are the stock tool's,
 * whose renderers are used only for a call that has no command in its arguments yet. While the
 * arguments are being written the command is shown as it is, and while it runs nothing but the
 * command is, so that the row doesn't flicker; everything else appears when it is done.
 *
 * Options are in ~/.pi/agent/bash-diff.json and <project>/.pi/bash-diff.json (config.ts).
 * Raw pointer input is watched to end a highlight the pointer left (pointer.ts).
 *
 * Installed as a Pi package (see README.md). To try it without installing: pi -e <repo>/extensions/bash-diff/index.ts
 */
import {
  CONFIG_DIR_NAME,
  generateDiffString,
  getAgentDir,
  renderDiff,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Container, getCapabilities, hyperlink, sliceByColumn, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { loadConfig, type Config } from "./config.ts";
import { parseScript } from "./parse.ts";
import { pointerLeft, watchInput, type ScreenRows } from "./pointer.ts";
import { placeItem } from "./place.ts";
import { formatDuration, hintBlock, renderBlocks, scriptBlock, sidebarWidthFor, writingBlock, type Block, type Change, type Item, type Style, type SymbolKind } from "./render.ts";
import { Snapshotter, type Changes } from "./snapshot.ts";
import { fitText, type Measure } from "./wrap.ts";

/** What this extension adds to the result's details. */
interface BashDiffDetails {
  bashDiff?: Changes;
}

/** The part of pi's theme used here. Structural, so that the file doesn't depend on pi's own type. */
interface Theme {
  fg(color: any, text: string): string;
  bold(text: string): string;
  italic?(text: string): string;
  underline(text: string): string;
}

/**
 * The theme color of each symbol: read blue, edited yellow, created green, deleted red, moves grey.
 * Pi's theme has no plain blue token, so a read borrows the color of a markdown link, which is blue
 * in the default theme.
 */
const SYMBOL_COLORS: Record<SymbolKind, string> = {
  read: "mdLink",
  edited: "warning",
  created: "success",
  deleted: "error",
  moved: "dim",
};

/** The look of the stock tools: the command in the title color, paths in the accent color and linked. */
function styleFor(theme: Theme, cwd: string): Style {
  return {
    dim: (t) => theme.fg("dim", t),
    command: (t) => theme.fg("toolTitle", theme.bold(t)),
    // The text of the sidebar (`+5 lines`, `Took 0.1s`): dim, and italic where the theme has it. The count
    // is white with the bar while the pointer is over the item
    notice: (t, hot) => theme.fg(hot ? "text" : "dim", theme.italic ? theme.italic(t) : t),
    // The lines of a command after its first: the same color, not bold
    commandBody: (t) => theme.fg("toolTitle", t),
    prompt: (t) => theme.fg("toolTitle", theme.bold(t)),
    verb: (t) => theme.fg("toolTitle", theme.bold(t)),
    // Output in the plain text color, clearer than the stock tool's dim one
    output: (t) => theme.fg("text", t),
    heading: (t) => theme.fg("text", theme.bold(theme.underline(t))),
    symbol: (kind, t) => theme.fg(SYMBOL_COLORS[kind], t),
    // The labels (`read`, `edited`...) have the color of their symbol, in bold like the other verbs
    label: (kind, t) => theme.fg(SYMBOL_COLORS[kind], theme.bold(t)),
    // The item under the pointer: its markers and bar in the plain text color, white on a dark theme
    hot: (t) => theme.fg("text", t),
    // The range of a read, as the stock read tool colors it
    range: (t) => theme.fg("warning", t),
    // Paths are links to the file where the terminal supports it, like the stock tools'
    path: (p, link = true, shown = p) => {
      const colored = theme.fg("accent", shown);
      // A path under the home directory is written `~/...`, which is not a path to link to
      const target = p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : resolve(cwd, p);
      return link && getCapabilities().hyperlinks ? hyperlink(colored, pathToFileURL(target).href) : colored;
    },
    // pi's own diff renderer, so the diffs look like the edit tool's: line numbers, +/- and changed words
    diff: (diff, path) => renderDiff(diff, { filePath: path }),
    // Cut text, plain or styled (a diff row), and add the ellipsis after it, so that it can be styled apart.
    // pi's truncateToWidth puts a full reset (ESC[0m) before its ellipsis, which also resets the row's
    // background color, and the ellipsis then shows on the terminal's own background.
    fit: (text, max) => fitText(text, max, measure),
  };
}

/** Where text is cut, with the escape codes it carries kept: pi's slicing carries the active styles over. */
const measure: Measure = {
  width: visibleWidth,
  slice: (text, start, length) => sliceByColumn(text, start, length, true),
};

/**
 * Per-row state. `context.state` is the same object for renderCall and renderResult of one tool
 * call, so the commands (call) and the diffs and output (result) share it.
 */
interface InspectorState {
  /** Items opened or closed by a click (see render.ts for the ids). Each click sets one. */
  open?: Record<string, boolean>;
  /** The global expanded mode (ctrl+O) the clicks were made in. */
  globalExpanded?: boolean;
}

/** The item the pointer is over. There is only one at a time, across all rows. */
interface HoverTarget {
  state: InspectorState;
  id: string;
  /** Draw the row of the item again. */
  invalidate(): void;
  /**
   * The screen rows the item takes, as of the last time the pointer was over it. What raw pointer input is
   * checked against to tell that the pointer left (pointer.ts).
   */
  rows?: ScreenRows;
}

/** Module level: one pointer, so one hovered item, wherever its row is. */
let hovered: HoverTarget | undefined;

/** The pointer entered an item that can open. */
function setHovered(next: HoverTarget): void {
  if (hovered?.state === next.state && hovered.id === next.id) {
    // Still the same item, which may have moved on the screen (a scroll, a resize)
    hovered.rows = next.rows;
    return;
  }
  const previous = hovered;
  hovered = next;
  previous?.invalidate();
  next.invalidate();
}

/**
 * The pointer is over something of ours that can't open. Pi only tells a component about the pointer
 * while it is over it, never that it left, so this is how the highlight of the item it came from
 * ends: every part of every row, a read line or a blank line included, clears it. A pointer that
 * leaves for something that isn't ours is not noticed (see DESIGN.md, Interaction).
 */
function clearHovered(): void {
  const previous = hovered;
  hovered = undefined;
  previous?.invalidate();
}

const isHoveredIn = (state: InspectorState) => (id: string) => hovered?.state === state && hovered.id === id;

/** What a row component does for an item: open it, and tell that the pointer is over it, and where. */
interface Actions {
  toggle(id: string): void;
  hover(id: string, rows?: ScreenRows): void;
}

/**
 * What the pointer does over an item, or over nothing of one (a blank line). Pi's event for
 * a component is how we know the pointer is on one of our items: `move` lights it if it can open. Over
 * anything else of ours it ends whatever was lit (the watch of raw input, pointer.ts, does the same for
 * a pointer that skips or leaves, and is what ends a highlight when the pointer leaves for something
 * that is not ours). A left click opens or closes the item if it can open. Every click is swallowed: one
 * that nobody handles falls through to the tool row, which toggles pi's expanded mode for the row, so
 * a click on a blank line would flip the whole result. Not handled for a move, so that nothing else is
 * held back.
 */
function mouseOver(event: TuiMouseEvent, item: Item | undefined, actions: Actions | undefined, span?: { from: number; to: number }) {
  if (event.type === "move") {
    if (item?.expandable && actions) {
      // Where the item is on the screen: the event knows where the pointer is both in the component
      // (`y`) and on the screen (`screenY`), so where the component starts, and the item's rows in it
      const top = span ? event.screenY - event.y + span.from : undefined;
      actions.hover(item.id, span && top !== undefined ? { top, bottom: top + (span.to - span.from) } : undefined);
    } else clearHovered();
    return undefined;
  }
  if (event.type !== "click" || event.button !== "left") return undefined;
  if (item?.expandable) actions?.toggle(item.id);
  return { handled: true };
}

/**
 * Several items one under the other, as one part: the script and the result. They are made once for
 * each draw, however many there are, and the pointer is routed to the item whose rows it is over. The
 * items change with their state (the script is two when collapsed or open, the result has a diff more
 * or fewer), which a part per item built once could not follow, and one part per item would build all
 * of them for each part.
 */
class ItemRows implements Component {
  private readonly build: (width: number) => Item[];
  private readonly actions?: Actions;
  /** Where each item's rows are in the last draw. */
  private placed: Array<{ item: Item; from: number; to: number }> = [];

  constructor(build: (width: number) => Item[], actions?: Actions) {
    this.build = build;
    this.actions = actions;
  }

  render(width: number): string[] {
    const rows: string[] = [];
    this.placed = [];
    for (const item of this.build(width)) {
      const own = placeItem(item, width, measure);
      this.placed.push({ item, from: rows.length, to: rows.length + own.length });
      rows.push(...own);
    }
    return rows;
  }

  handleMouse(event: TuiMouseEvent) {
    const hit = this.placed.find((p) => event.y >= p.from && event.y < p.to);
    return mouseOver(event, hit?.item, this.actions, hit ? { from: hit.from, to: hit.to } : undefined);
  }

  invalidate(): void {}
}

/**
 * Whether an item is open: what a click made it, else the global expanded mode (`app.tools.expand`,
 * ctrl+O unless the user rebound it), which opens every item. Changing the global mode forgets the
 * clicks, so that the key opens or closes them all.
 */
function openState(state: InspectorState, globalExpanded: boolean): (id: string) => boolean {
  if (state.globalExpanded !== globalExpanded) {
    state.globalExpanded = globalExpanded;
    state.open = {};
  }
  return (id) => state.open?.[id] ?? globalExpanded;
}

/** What the items of a row do, for its state: open on a click, highlight on hover. */
function actionsFor(state: InspectorState, isOpen: (id: string) => boolean, invalidate: () => void): Actions {
  return {
    toggle: (id) => {
      // A click sets the item to the opposite of what is shown, which may be the global mode's
      state.open = { ...state.open, [id]: !isOpen(id) };
      invalidate();
    },
    hover: (id, rows) => setHovered({ state, id, invalidate, rows }),
  };
}

/** The blocks of the result as items, a blank line between them an item that takes no click. */
const asItems = (blocks: Block[]): Item[] =>
  blocks.map((block) => (block.kind === "item" ? block : { kind: "item", id: "spacer", lines: [""], expandable: false }));

/** A key as the hint writes it: `ctrl+o` is `Ctrl+O`, several keys (`ctrl+o/alt+x`) each the same way. */
const capitalizeKeys = (keys: string) => keys.replace(/(^|[+/ ])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());

/**
 * The terminal UI, as far as is known: its mode (`regular` or `fullscreen`) says whether there is a pointer to
 * click with. Regular mode leaves the mouse to the terminal, so there the only way to open things is the key,
 * which the last line of the call names. Read when the line is drawn, so a mode that is switched is followed.
 */
let tuiRef: { mode?: string } | undefined;

/**
 * The columns of the sidebar's text, the same for the script and the result, which are drawn apart.
 * It is measured from fixed texts (the longest count and duration), not from the terminal, so a resize
 * can't make it stale: the row's width is read at draw time, and only it changes.
 */
const SIDEBAR_WIDTH = sidebarWidthFor(visibleWidth);

/**
 * Unchanged lines kept around a change in a diff, shown when it is open. The edit tool's default is 4.
 * Collapsed, a diff is its changed lines only, so this only decides how much an open one shows.
 */
const DIFF_CONTEXT_LINES = 5;

export default function (pi: ExtensionAPI) {
  // Without a say in how tools are drawn (an older pi) there is nothing to show the changes in: do nothing
  if (typeof pi.registerToolRenderer !== "function") return;

  // The options (config.ts). The user's file is read when the extension loads, so that rows drawn
  // before the session starts have them; the project's file when the session starts, since it needs
  // the working directory and whether the project is trusted. A /reload runs both again.
  const userConfigFile = join(getAgentDir(), "bash-diff.json");
  let config: Config = loadConfig([userConfigFile]).config;

  // Undoes the watch of raw pointer input (pointer.ts), if one is on
  let stopWatching: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    // A project's file is code-adjacent input like its extensions: only honored once it is trusted
    const projectFile = ctx.isProjectTrusted?.() ? [join(ctx.cwd, CONFIG_DIR_NAME, "bash-diff.json")] : [];
    const loaded = loadConfig([userConfigFile, ...projectFile]);
    config = loaded.config;
    if (loaded.problems.length > 0 && ctx.hasUI) ctx.ui.notify(`bash-diff: ${loaded.problems.join("; ")}`, "warning");

    // Pi never says the pointer left an item, so a highlight stays when the pointer skips the row or
    // leaves the window. The terminal's raw input does say where it went: see pointer.ts. A widget's
    // factory is given the TUI, which is how an extension can get at it; the widget is empty and gone at once
    stopWatching?.();
    stopWatching = undefined;
    if (ctx.mode === "tui") {
      ctx.ui.setWidget("bash-diff-pointer", (tui) => {
        tuiRef = tui as { mode?: string };
        stopWatching = watchInput(tui as { handleTerminalInput?: unknown }, (data) => {
          if (hovered?.rows && pointerLeft(data, hovered.rows, process.stdout.columns)) clearHovered();
        });
        return { render: () => [], invalidate() {} };
      });
      ctx.ui.setWidget("bash-diff-pointer", undefined);
    }
  });

  // A new session starts without a highlight, and the pointer is not watched any more
  pi.on("session_shutdown", async () => {
    hovered = undefined;
    tuiRef = undefined;
    await Promise.all([...pending.keys()].map((id) => release(id)));
    stopWatching?.();
    stopWatching = undefined;
  });

  // The snapshot taken before each bash call, until its result is in: the project is snapshotted around
  // the stock tool, which is left as it is, by the events on either side of its execution. Nothing here
  // may make the command fail: a snapshot that can't be taken just means no changes are listed.
  const pending = new Map<string, { snapshotter: Snapshotter; before: string }>();

  /** Forget a call's snapshot and remove the files it used. */
  const release = async (toolCallId: string) => {
    const entry = pending.get(toolCallId);
    pending.delete(toolCallId);
    await entry?.snapshotter.close().catch(() => {});
  };

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    let snapshotter: Snapshotter | null = null;
    try {
      snapshotter = await Snapshotter.open(ctx.cwd);
      const before = await snapshotter?.take();
      if (snapshotter && before) pending.set(event.toolCallId, { snapshotter, before });
      else await snapshotter?.close();
    } catch {
      await snapshotter?.close().catch(() => {});
    }
  });

  // The stock tool reports a non-zero exit as a result with `isError`, it doesn't throw, so a failed
  // command gets its changes too. The changes go in the result's `details`, which the model never sees
  // and a saved session renders again without the repository. This replaces the details, so the stock
  // ones are kept in it.
  pi.on("tool_result", async (event) => {
    if (event.toolName !== "bash") return;
    const entry = pending.get(event.toolCallId);
    if (!entry) return;
    try {
      const after = await entry.snapshotter.take();
      const changes = after ? await entry.snapshotter.diff(entry.before, after, (a, b) => generateDiffString(a, b, DIFF_CONTEXT_LINES).diff) : null;
      return changes ? { details: { ...(event.details as object | undefined), bashDiff: changes } } : undefined;
    } catch {
      return undefined;
    } finally {
      await release(event.toolCallId);
    }
  });

  // A call that is blocked or aborted gets no result: its snapshot is let go when it ends
  pi.on("tool_execution_end", async (event) => {
    if (event.toolName === "bash") await release(event.toolCallId);
  });

  // Draw bash calls our way. The stock tool stays registered and keeps its execution, schema and what the model sees;
  // only how it is drawn is ours, and where we have nothing to draw (a call with no command yet) its renderers are used.
  pi.registerToolRenderer((toolName, next) => {
    if (toolName !== "bash") return next();
    const stock = next();
    return {
      ...stock,

      renderCall(args, theme, context) {
        // The arguments of a call still streaming in may not have a command yet
        if (typeof args.command !== "string") return stock?.renderCall?.(args, theme, { ...context, lastComponent: undefined }) ?? new Container();
        const style = styleFor(theme, context.cwd);
        const state = context.state as InspectorState;

        // The arguments are still being written: the command as it is so far, as it is. Splitting it
        // into commands and reads would change with every token (a heredoc is one command until its
        // end is written, then two), and the row would jump about. `isPartial` is also true until a
        // result arrives, so a call restored from a session, which has a result, is never this
        if (!context.argsComplete && !context.executionStarted && context.isPartial) {
          return new ItemRows(() => [writingBlock(args.command, style)]);
        }
        const isOpen = openState(state, context.expanded);
        const parsed = parseScript(args.command, { cwd: context.cwd, home: homedir() });

        const row = new Container();
        const actions = actionsFor(state, isOpen, context.invalidate);
        const isHovered = isHoveredIn(state);
        // How long it took is the first line of the script's sidebar, if recorded: a call saved before
        // durations were recorded has none, and while the command runs there is none yet
        const took = context.durationMs === undefined ? undefined : `Took ${formatDuration(context.durationMs)}`;
        // The script is one item: `$ first command` on top, as the stock tool shows a call, the rest of it
        // collapsed or open (render.ts). Built at draw time: how a long command is cut depends on the
        // width, and what the rows are on whether the script is open
        row.addChild(
          new ItemRows((width) => {
            const view = { isOpen, isHovered, width, measure: visibleWidth, sidebarWidth: SIDEBAR_WIDTH, commandPreviewLines: config.commandPreviewLines, took };
            return [scriptBlock(parsed.commands, style, view)];
          }, actions),
        );
        return row;
      },

      renderResult(result, _options, theme, context) {
        // While the command runs, nothing but the command above: the built-in's streaming output and its
        // elapsed-time line change with every chunk, and everything under the command would flicker. The
        // output is shown once, with the changes, when the command is done
        if (context.isPartial) return new Container();

        const style = styleFor(theme, context.cwd);
        const state = context.state as InspectorState;
        const isOpen = openState(state, context.expanded);
        // Without a snapshot (not a git repository, or git took too long) there are no changes to show
        const changes = (result.details as BashDiffDetails | undefined)?.bashDiff ?? { root: context.cwd, files: [], omitted: 0 };
        // Paths are stored relative to the repository root, and shown relative to the working directory
        const shown: Change[] = changes.files.map((file) => ({
          ...file,
          path: relative(context.cwd, join(changes.root, file.path)),
          ...(file.from !== undefined ? { from: relative(context.cwd, join(changes.root, file.from)) } : {}),
        }));
        const raw = result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
        // The tool's placeholder for a command that printed nothing, not output to show
        const output = raw.trim() === "(no output)" ? "" : raw;
        // A failed command is shown the same way: what it changed before failing matters, and its error
        // is the output
        // The files the command reads are shown here, after what it changed, not under the command: the
        // model had not seen them when it chose its edits
        const command = (context.args as { command?: unknown } | undefined)?.command;
        const parsed = typeof command === "string" ? parseScript(command, { cwd: context.cwd, home: homedir() }) : undefined;
        const make = (width?: number) =>
          renderBlocks(
            shown,
            changes.omitted,
            output,
            style,
            {
              isOpen,
              isHovered: isHoveredIn(state),
              width,
              measure: visibleWidth,
              sidebarWidth: SIDEBAR_WIDTH,
              diffPreviewLines: config.editPreviewLines,
              outputPreviewLines: config.outputPreviewLines,
            },
            parsed?.reads ?? [],
          );

        const row = new Container();
        const actions = actionsFor(state, isOpen, context.invalidate);
        // In regular mode, where there is no pointer, a last line names the key that opens and closes
        // everything, if anything can be opened. The script is part of that, and it is drawn by `renderCall`:
        // it is built here the same way to ask it
        const key = capitalizeKeys(context.keyText("app.tools.expand"));
        const took = context.durationMs === undefined ? undefined : `Took ${formatDuration(context.durationMs)}`;
        row.addChild(
          new ItemRows((width) => {
            const items = asItems(make(width));
            if (key && tuiRef?.mode === "regular") {
              const view = { isOpen, width, measure: visibleWidth, sidebarWidth: SIDEBAR_WIDTH, commandPreviewLines: config.commandPreviewLines, took };
              const script = parsed ? scriptBlock(parsed.commands, style, view) : undefined;
              if (script?.expandable || items.some((item) => item.expandable)) {
                items.push(hintBlock(`${key}: expand/collapse all`, style, view));
              }
            }
            return items;
          }, actions),
        );
        return row;
      },
    };
  });
}
