/**
 * render: the commands, what they changed, and what they printed, as lines for the tool row.
 *
 * Everything is built as *items* (`Item`): a header line and its content, which a click opens or
 * closes on its own. An item says whether it can open at all (`expandable`), so that the row can
 * leave the rest inert. Whether one is open, hovered or cut to the row's width comes in through
 * `View`, so this file holds no state.
 *
 * A row has two columns. The main one holds the lines of the item, with the gutter (the marker or bar
 * that starts each row). The sidebar at the right edge holds what is *about* the item: how long the
 * call took and how many lines are not shown. An item's `lines` are the main column only; its
 * `sidebar` is what place.ts attaches once the lines are wrapped, since the sidebar's rows are those
 * of the wrapped item. An item with nothing to say there has no sidebar and takes the whole row.
 *
 * Pure, no Pi imports. Colors come in through `Style`, so tests use an identity style and can check
 * the text, or a tagging style and check what has which color.
 */
import { DEFAULT_CONFIG } from "./config.ts";
import type { Command } from "./parse.ts";

/**
 * How things look. The first five hooks are required. The others do nothing when absent, so a test that
 * doesn't care about colors passes the five as identity functions.
 */
export interface Style {
  /** The markers (symbols, chevrons, dots), the gutter bar, ellipses and counts. */
  dim(text: string): string;
  /** The first line of a command, as the stock bash tool shows a command: the title color, bold. */
  command(text: string): string;
  /** The verbs of the change lines. */
  verb(text: string): string;
  /** Command output. */
  output(text: string): string;
  /** The `output` heading, bold and underlined. */
  heading(text: string): string;
  /** The lines of a command after its first: the same color as `command`, not bold. `command` when absent. */
  commandBody?(text: string): string;
  /** The `$` that starts the script, as the stock bash tool shows it: the title color, bold. `dim` when absent. */
  prompt?(text: string): string;
  /**
   * The text of the sidebar (`+5 lines`, `Took 0.1s`, `Ctrl+O: expand`): dim and italic. The `+5 lines` is
   * white (`hot`) while the pointer is over the item. `dim` when absent.
   */
  notice?(text: string, hot?: boolean): string;
  /** A marker or bar of the item under the pointer: white. Not highlighted when absent. */
  hot?(text: string): string;
  /** The label of a kind (`read`, `edited`...), bold, in the color of its kind. `verb` when absent. */
  label?(kind: SymbolKind, text: string): string;
  /** A symbol, in the color of its kind. `dim` when absent. */
  symbol?(kind: SymbolKind, text: string): string;
  /** Cut a text (styled or not) to `max` columns with a trailing `...`. Never cuts when absent. */
  fit?(text: string, max: number): { text: string; truncated: boolean };
  /** The range after a read's path (`:5-9`): yellow, as the stock read tool shows it. Plain when absent. */
  range?(text: string): string;
  /**
   * A file path as shown: colored, and a link to the file unless `link` is false. `shown` is the text
   * when it is not the whole path (a cut one). Plain text when absent.
   */
  path?(path: string, link?: boolean, shown?: string): string;
  /** A diff as the edit tool shows it: line numbers, +/- and colors. The diff text itself when absent. */
  diff?(diff: string, path: string): string;
}

/** A changed file as displayed. */
export interface Change {
  /** As shown: relative to the working directory. */
  path: string;
  status: "added" | "modified" | "deleted" | "moved";
  /** For a moved file, where it was, as shown. */
  from?: string;
  added: number;
  removed: number;
  diff?: string;
  note?: string;
  /** Set for a deleted folder: how many files it held. `path` is the folder. */
  files?: number;
}

export interface View {
  /** Whether an expandable item is open: the script, the reads, a diff, the output. A click on it toggles it. */
  isOpen(id: string): boolean;
  /** The width of the row, which decides where a long command is cut and how much room the main column has. Not cut when absent. */
  width?: number;
  /** Whether the pointer is over an item. Only items that can open are highlighted. */
  isHovered?(id: string): boolean;
  /**
   * The width of a text, escape codes not counted. With the `width`, it decides where a long command or
   * path is cut. Nothing is cut without either.
   */
  measure?: (text: string) => number;
  /**
   * The columns of the text in the sidebar, the same for every item of a call (see `sidebarWidthFor`).
   * With the `width` it gives the items that have something to say there a sidebar, if the row has room
   * for one. None when absent.
   */
  sidebarWidth?: number;
  /**
   * How long the call took, as written: `Took 0.1s`. It is the first line of the script's sidebar. Not
   * shown when absent (a call saved before it was recorded, or still running).
   */
  took?: string;
  /** The most rows a collapsed diff takes, at least 2. `DIFF_PREVIEW_LINES` when absent. */
  diffPreviewLines?: number;
  /**
   * The most rows the collapsed script takes, at least 2. A command with more lines than the rows left
   * is joined into one row. `DEFAULT_CONFIG.commandPreviewLines` when absent.
   */
  commandPreviewLines?: number;
  /** The most rows the collapsed output takes, at least 2. `PREVIEW_LINES` when absent. */
  outputPreviewLines?: number;
}

/**
 * A command is cut this many columns before the right edge, so that it never reaches it. Not zero:
 * a line that fills the last column can wrap in some terminals.
 */
const COMMAND_MARGIN = 1;

/**
 * A part of the result that a click can act on, or a blank line between parts. `id` names the item
 * in the row's state (`script`, `reads`, `file:<path>`, `output`), `expandable` is whether there is
 * anything to open, which is also whether it reacts to the pointer.
 */
export type Item = {
  kind: "item";
  id: string;
  lines: string[];
  expandable: boolean;
  /**
   * The bar (`│`, styled) that the rows after the first of a wrapped line start with, for a line that
   * starts with the prompt: where a header would indent its continuation, a command is behind the bar.
   */
  wrapBar?: string;
  /** What goes in the sidebar next to the rows of the item. None for the reads, the deleted files, and rows too narrow for it. */
  sidebar?: Sidebar;
};
export type Block = { kind: "spacer" } | Item;

/**
 * The sidebar of an item, all of it styled: text, right-aligned, on the rows of the item. The `top`
 * lines run from the first row down, the `bottom` lines up from the last. A row that has none has
 * nothing there. When there are more lines than rows, the last of the `top` are left out first.
 */
export interface Sidebar {
  /** The columns of its text. */
  width: number;
  top: string[];
  bottom: string[];
}

/** The most rows the collapsed output takes, unless the view says otherwise (config.ts). The stock bash tool's preview is this long too. */
const PREVIEW_LINES = DEFAULT_CONFIG.outputPreviewLines;

/** The most rows a collapsed diff takes, unless the view says otherwise (config.ts). Longer diffs are cut. */
export const DIFF_PREVIEW_LINES = DEFAULT_CONFIG.editPreviewLines;

/** Stands for a newline in a command shown on one row, dim: `cat <<EOF ⏎ line ⏎ EOF`. */
const NEWLINE = "⏎";

/** The id of the script as a whole: its first row, and its rows while it is collapsed. */
const SCRIPT_ID = "script";

/** Starts the first row of the script: `$ ls`, as the stock tool shows a call. */
const PROMPT = "$";

/** Marks the output when it has nothing to open: the same circle as a read, but dim. */
const OUTPUT_DOT = "●";

/**
 * The symbol of each kind of change, and of reading. They are the marker of an item that has
 * nothing to open: an item that can open has a chevron instead, whatever its kind.
 */
const SYMBOL = { read: "●", edited: "±", created: "+", deleted: "✕", moved: "➜" } as const;

/** What a symbol stands for, which decides its color. */
export type SymbolKind = keyof typeof SYMBOL;

/** Marks an item that a click can open: pointing right while collapsed, down while open. */
const CHEVRON = { collapsed: "▶", open: "▼" } as const;

/** The id of the output item. A file's diff is `file:<path>`. */
export const OUTPUT_ID = "output";

/** How the markers and bars of an item are colored. */
interface Look {
  /** The kind of change, which decides the color. Dim without one. */
  kind?: SymbolKind;
  /** The pointer is over the item: white. */
  hot?: boolean;
}

/** The color of a marker or bar: white when hot, else the color of its kind, else dim. */
function tint(text: string, style: Style, look: Look = {}): string {
  if (look.hot && style.hot) return style.hot(text);
  return look.kind && style.symbol ? style.symbol(look.kind, text) : style.dim(text);
}

/**
 * A line of content under a section header: a continuous vertical bar, then the line. The bar
 * keeps the content apart from the header, which a chevron would otherwise line it up with. It is
 * grey, or the color of the kind of change whose content it is. An empty line is the bar alone, so
 * that the bar stays unbroken. wrap.ts relies on the bar being the first character of such a line.
 */
function gutter(line: string, style: Style, look?: Look): string {
  return tint("│", style, look) + (line === "" ? "" : ` ${line}`);
}

/**
 * The bar of the last row of a cut item (`┊ rm a b && ...`), in the main column and the sidebar: a
 * dashed vertical line (box drawing, so it joins the solid bar above it) that says the content stops
 * here and there is more. Same color and place as the solid bar. wrap.ts knows it as a bar.
 */
const NOTICE_BAR = "┊";

/** What the sidebar says of a cut item: how many lines opening shows that are not shown now. */
function moreText(hidden: number): string {
  return `+${hidden} line${hidden === 1 ? "" : "s"}`;
}

/**
 * A line as it is drawn: tabs as pi's Text writes them, and no carriage returns (a progress bar's `\r`
 * would move the cursor). Done where lines are made, not where they are drawn, since the widths that
 * rows are cut to are those of the text as drawn.
 */
const plain = (line: string) => line.replace(/\t/g, "   ").replace(/\r/g, "");

/** The columns between the end of the main column and the sidebar's column. None: its column is as wide as its longest text, so a short one is already set apart. */
export const SIDEBAR_GAP = 0;

/** The widest a sidebar's text gets: longer is cut. */
const MAX_SIDEBAR_TEXT = 20;

/** The fewest columns the main column is left with. A row with less room than this has no sidebar. */
const MIN_MAIN_COLUMNS = 24;

/** The columns the sidebar takes at the right of a row: the gap, its text, and the margin. */
export function sidebarColumns(textWidth: number): number {
  return SIDEBAR_GAP + textWidth + COMMAND_MARGIN;
}

/**
 * The columns of the sidebar's text: the widest thing it can hold, so that it is the same for every
 * item of a call, and for a call whether it is open or collapsed. A count or duration is measured at
 * its longest likely.
 */
export function sidebarWidthFor(measure: (text: string) => number): number {
  return Math.min(MAX_SIDEBAR_TEXT, Math.max(...[moreText(99_999), "Took 99m 59s"].map(measure)));
}

/** Whether items that have something for a sidebar get one in this view: there is a width to place it by, and the main column keeps enough of it. */
function hasSidebar(view: View): boolean {
  return view.width !== undefined && view.sidebarWidth !== undefined && view.width - sidebarColumns(view.sidebarWidth) >= MIN_MAIN_COLUMNS;
}

/**
 * The columns a row has for its own content, marker included: the row less its margin, or less the
 * sidebar for an item that has one. Infinity without a width, which cuts nothing.
 */
function mainColumns(view: View, sided: boolean): number {
  if (view.width === undefined) return Infinity;
  return view.width - (sided ? sidebarColumns(view.sidebarWidth!) : COMMAND_MARGIN);
}

/**
 * The last row of a cut item: its content and an ellipsis after it, dim, that says the item goes on
 * (`┊ rm a b && ...`). If it is too long for the row it is cut, and its own ellipsis serves. A row that
 * was cut for the width already has its ellipsis (`alreadyCut`), and gets none more. The count of what
 * is not shown is not here: it is in the sidebar.
 */
function endRow(prefix: string, content: string, style: Style, view: View, columns: number, alreadyCut = false): string {
  if (alreadyCut) return `${prefix} ${content}`;
  const ellipsis = style.dim(ELLIPSIS);
  const room = columns - 2;
  if (!view.measure || view.measure(content) + 1 + ELLIPSIS.length <= room) return `${prefix} ${content} ${ellipsis}`;
  const fitted = style.fit?.(content, Math.max(1, room)) ?? { text: content, truncated: false };
  return `${prefix} ${fitted.truncated ? fitted.text.slice(0, -ELLIPSIS.length) + ellipsis : fitted.text}`;
}

/** The dotted bar that starts the last row of a cut item. */
const dottedBar = (style: Style, look?: Look) => tint(NOTICE_BAR, style, look);

/**
 * The sidebar of an item, or none if there is nothing to put in it or the view has no room for one.
 * `more` is how many lines of the item are not shown (0 for an item that isn't cut), its bottom line.
 * `top` are the texts from the first row down.
 */
function sidebarOf(view: View, style: Style, look: Look, more = 0, top: string[] = []): Sidebar | undefined {
  if (!hasSidebar(view) || (more === 0 && top.length === 0)) return undefined;
  const text = (t: string, hot = false) => (style.notice ? style.notice(t, hot) : style.dim(t));
  return {
    width: view.sidebarWidth!,
    // Only the bottom line lights up with the item: the others say how the call went, not what the item is
    top: top.map((t) => text(t)),
    bottom: more > 0 ? [text(moreText(more), look.hot)] : [],
  };
}

/**
 * How many rows of `total` a cut item keeps: all of them if they fit the `limit`, else the limit, or
 * fewer if keeping that many would leave out only one line. What is left out is at least two lines: for
 * one, the count in the sidebar would be the line itself that could have been shown. The sidebar takes
 * no rows of its own.
 */
function keptRows(total: number, limit: number): number {
  return total <= limit ? total : Math.min(limit, total - 2);
}

/** A file the command reads, as the parser found it. */
export interface ReadFile {
  /** As shown: relative to the working directory when inside it. */
  path: string;
  range?: string;
}

/** The id of the reads item. */
const READS_ID = "reads";

/** The id of the deleted files item. */
const DELETED_ID = "deleted";

/** The fewest columns worth cutting a path to in a collapsed list. Less, and it goes under "(N more)". */
const MIN_CUT_PATH = 8;

/** What style.fit ends a cut text with. */
const ELLIPSIS = "...";

/** One file in a folded list: its path, and what is written after it (a range, a count). */
interface ListEntry {
  path: string;
  /** Whether the path is a link to the file. Not for a file that is gone. */
  link: boolean;
  /** What follows the path, as written: `:5-9`, ` -3`. Outside the link, and counted in the width. */
  suffix: string;
  /** Style the suffix. */
  paint(text: string): string;
}

/**
 * A list of files as one item, for the reads and the deleted files. Collapsed, a single line: the
 * label, then the paths in order, joined by commas, as many as fit the row. The one that doesn't fit
 * is cut with an ellipsis, the rest are counted (`(2 more)`). Open, one path per line behind the bar,
 * lined up under the first, each cut to the row if it is longer. It opens exactly when the collapsed
 * line is cut off: a list that is whole on its line has nothing to open, and has its kind's symbol
 * instead of a chevron. (A single path too long for the row opens to the same line: the open list
 * cuts its paths to the row as well.)
 */
function foldedList(kind: SymbolKind, id: string, label: string, entries: ListEntry[], style: Style, view: View): Item {
  const styledLabel = (style.label ?? ((_, t) => style.verb(t)))(kind, label);
  const look = (hot: boolean): Look => ({ kind, hot });
  // A path as shown, with its suffix. A cut path's ellipsis is not part of the link: the link is the
  // file as far as it is written, and the ellipsis is dim text next to it
  const show = (entry: ListEntry, fitted: { text: string; truncated: boolean }) => {
    const path = style.path
      ? fitted.truncated
        ? style.path(entry.path, entry.link, fitted.text.slice(0, -ELLIPSIS.length)) + style.dim(ELLIPSIS)
        : style.path(entry.path, entry.link, fitted.text)
      : fitted.text;
    return path + (entry.suffix ? entry.paint(entry.suffix) : "");
  };
  // A path cut to `max` columns, suffix included
  const cut = (entry: ListEntry, max: number) => style.fit?.(entry.path, Math.max(1, max - entry.suffix.length)) ?? { text: entry.path, truncated: false };
  const whole = (entry: ListEntry) => ({ text: entry.path, truncated: false });

  // Columns for the entries: the row, less the margin, the marker and its space, and the label and its space
  const indent = label.length + 1;
  const room = view.width === undefined ? Infinity : Math.max(COMMAND_MARGIN, view.width - COMMAND_MARGIN - 2 - indent);

  // Collapsed: entries while they fit, each after its comma and, if more come after it, with room for the count
  const parts: string[] = [];
  let used = 0;
  let hidden = 0;
  // Whether the line leaves anything out: a path cut or paths counted. This is what makes it expandable
  let cutOff = false;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const after = entries.length - i - 1;
    const count = after > 0 ? ` (${after} more)` : "";
    const separator = i > 0 ? 2 : 0;
    if (used + separator + entry.path.length + entry.suffix.length + count.length <= room) {
      parts.push((i > 0 ? style.dim(", ") : "") + show(entry, whole(entry)));
      used += separator + entry.path.length + entry.suffix.length;
      continue;
    }
    cutOff = true;
    // Doesn't fit. Cut it if there is room worth cutting to (always for the first), else leave it to the count
    const left = room - used - separator - count.length;
    if (i === 0 || left >= MIN_CUT_PATH) {
      parts.push((i > 0 ? style.dim(", ") : "") + show(entry, cut(entry, left)));
      hidden = after;
    } else {
      hidden = entries.length - i;
    }
    break;
  }
  const more = hidden > 0 ? ` ${style.dim(`(${hidden} more)`)}` : "";

  // Expandable exactly when the line is cut off
  const expandable = cutOff;
  const isOpen = expandable && view.isOpen(id);
  const hot = expandable && view.isHovered?.(id) === true;

  if (!isOpen) {
    const marker = expandable ? CHEVRON.collapsed : SYMBOL[kind];
    return { kind: "item", id, lines: [marked(marker, `${styledLabel} ${parts.join("")}${more}`, style, look(hot))], expandable };
  }
  // Open: one path per line, behind the bar and lined up with the first, which is on the header
  const lines = entries.map((entry) => show(entry, cut(entry, room)));
  return {
    kind: "item",
    id,
    lines: [
      marked(CHEVRON.open, `${styledLabel} ${lines[0]}`, style, look(hot)),
      ...lines.slice(1).map((line) => gutter(" ".repeat(indent) + line, style, look(hot))),
    ],
    expandable,
  };
}

/**
 * The files the command reads, as one folded list. The range follows its path as the stock read tool
 * writes it (`README.md:5-9`), in the color of the stock tool's, outside the link.
 */
export function readsBlock(reads: ReadFile[], style: Style, view: View): Item | undefined {
  if (reads.length === 0) return undefined;
  const entries = reads.map((read): ListEntry => ({ path: read.path, link: true, suffix: read.range ? `:${read.range}` : "", paint: style.range ?? ((t) => t) }));
  return foldedList("read", READS_ID, "read", entries, style, view);
}

/**
 * The deleted files, as one folded list: `deleted a.ts, b.ts`. A folder deleted whole is one entry,
 * `docs/ (5 files)`. Not linked, the files are gone, and without line counts, which a file that is gone
 * has no use for. A note (a submodule) is shown instead of nothing.
 */
function deletedBlock(deleted: Change[], style: Style, view: View): Item | undefined {
  if (deleted.length === 0) return undefined;
  const entries = deleted.map((change): ListEntry => {
    // A folder is its name with a slash and how many files it held. A file is its name, and the note
    // there is (a submodule), dim. There is nothing else to say about a file that is gone
    const suffix =
      change.files !== undefined ? ` (${change.files} file${change.files === 1 ? "" : "s"})` : change.note ? ` (${change.note})` : "";
    return { path: change.files !== undefined ? `${change.path}/` : change.path, link: false, suffix, paint: style.dim };
  });
  return foldedList("deleted", DELETED_ID, "deleted", entries, style, view);
}

/** The `$` that starts a script: the title color, bold, and white while the pointer is over the script. */
function prompt(style: Style, look?: Look): string {
  return look?.hot && style.hot ? style.hot(PROMPT) : (style.prompt ?? style.dim)(PROMPT);
}

/** A marker as it is drawn: the prompt in its own style, any other in the color of its kind, white when hot. */
function markerText(marker: string, style: Style, look?: Look): string {
  return marker === PROMPT ? prompt(style, look) : tint(marker, style, look);
}

/**
 * A marker in front of a section header, in the color of the kind of change it belongs to. The
 * chevrons and dots of output have no kind and are dim. The marker is always one column wide and
 * followed by one space: wrap.ts indents wrapped rows by that.
 */
function marked(marker: string, rest: string, style: Style, look?: Look): string {
  return `${markerText(marker, style, look)} ${rest}`;
}

/**
 * The script as one item, in rows. `$ first command` on top, as the stock tool shows a call, and every
 * row after it behind a `│` bar. A command is told from the continuation lines of the one before it
 * by its first line being bold, the rest of its lines regular. It has one of three forms:
 *
 * - **Plain**, when everything fits in `commandPreviewLines` rows as it is written: every command
 *   with all of its lines. Nothing to open.
 * - **Collapsed**, when it doesn't fit: commands in order while there are rows left. A command whose
 *   lines don't fit the rows left is joined into one row, its lines separated by a dim `⏎`, and that
 *   row is cut before the right edge with an ellipsis if it is still too long. That is the only
 *   place `⏎` is used: a command that fits stays as it is written. The sidebar says how many more lines
 *   opening shows, `+5 lines`, and its last bar is dotted.
 * - **Open**: every command with all of its lines. Long lines are not cut but wrapped.
 *
 * Collapsed and open are the whole script, never one command: a click on any of its rows switches
 * between them.
 *
 * It is one item, from the `$` row down: a click on any row of it, or the pointer over any, is on the
 * script. The `$` is white while the pointer is over it, like the bars and markers of the others.
 */
export function scriptBlock(commands: Command[], style: Style, view: View): Item {
  // Whether it has a sidebar depends on what it says (how long the call took, how many rows are left out)
  // and what it says on how wide the main column is: a row cut for the width can leave out rows that
  // the whole row doesn't. So build it with the whole row first, and again with the sidebar's room if
  // it ended up with one
  const whole = scriptItem(commands, style, view, false);
  return whole.sidebar ? scriptItem(commands, style, view, true) : whole;
}

/** The script for `scriptBlock`, in a main column with the sidebar's room or the whole row's. */
function scriptItem(commands: Command[], style: Style, view: View, sided: boolean): Item {
  // The most rows the collapsed script takes. At least 2: what is left out must be at least two lines
  const limit = Math.max(2, view.commandPreviewLines ?? DEFAULT_CONFIG.commandPreviewLines);
  const columns = mainColumns(view, sided);
  // The lines of a command. Only the first line is stripped of its indentation, a later one is as written
  const linesOf = (command: Command) => command.text.trim().split("\n").map((line) => plain(line).trimEnd());
  // `&&`, `||` or `;` after the command, faint, where its last row ends
  const connectorOf = (command: Command) => (command.connector ? ` ${style.dim(command.connector)}` : "");
  // Room for a row's text: the row, less the margin, the marker and its space, and, on the last row
  // of a command, the connector. It stays after a cut row, since it says how the command joins the next
  const roomFor = (command: Command, last: boolean) =>
    columns === Infinity ? Infinity : Math.max(COMMAND_MARGIN, columns - 2 - (last && command.connector ? command.connector.length + 1 : 0));
  // The first line of a command is bold, the rest of its lines regular
  const first = (text: string) => style.command(text);
  const body = (text: string) => (style.commandBody ?? style.command)(text);
  // A row of lines joined by `⏎`: the first line bold, the rest regular, the `⏎` dim
  const joinedRow = (text: string) => text.split(NEWLINE).map((part, k) => (k === 0 ? first(part) : body(part))).join(style.dim(NEWLINE));
  // Cut `text` to the row, the ellipsis dim like the sidebar's text, not in the command's style. `show` is how
  // the text is shown, the ellipsis excepted
  const cut = (text: string, room: number, show: (text: string) => string) => {
    const fitted = style.fit?.(text, room) ?? { text, truncated: false };
    return { row: fitted.truncated ? show(fitted.text.slice(0, -ELLIPSIS.length)) + style.dim(ELLIPSIS) : show(fitted.text), cut: fitted.truncated };
  };

  /** One command as the rows it takes in this form, and what had to be done to it to fit. */
  interface Shown {
    rows: string[];
    /** For each row, whether it was cut for the width. */
    rowCut: boolean[];
    joined: boolean;
    cut: boolean;
  }
  /** The commands in the rows of one form: collapsed to the rows there are, or open with all of them. */
  const layout = (open: boolean, rowLimit: number) => {
    const shown: Shown[] = [];
    let used = 0;
    let hidden = 0;
    for (const command of commands) {
      const lines = linesOf(command);
      if (open) {
        // Every line, the connector on the last
        shown.push({ rows: lines.map((line, k) => (k === 0 ? first(line) : body(line)) + (k === lines.length - 1 ? connectorOf(command) : "")), rowCut: lines.map(() => false), joined: false, cut: false });
        continue;
      }
      const left = rowLimit - used;
      if (left <= 0) {
        hidden++;
      } else if (lines.length <= left) {
        // Fits as it is written, each row cut to the width if it must be
        const rows = lines.map((line, k) => cut(line, roomFor(command, k === lines.length - 1), k === 0 ? first : body));
        shown.push({ rows: rows.map((r, k) => r.row + (k === rows.length - 1 ? connectorOf(command) : "")), rowCut: rows.map((r) => r.cut), joined: false, cut: rows.some((r) => r.cut) });
        used += lines.length;
      } else {
        // Doesn't fit the rows left: one row, its lines joined
        const one = cut(lines.map((line, k) => (k === 0 ? line : line.trim())).join(` ${NEWLINE} `), roomFor(command, true), joinedRow);
        shown.push({ rows: [one.row + connectorOf(command)], rowCut: [one.cut], joined: true, cut: one.cut });
        used += 1;
      }
    }
    return { shown, hidden };
  };

  // The lines of the script as written, and how many a collapsed form leaves out
  const asWritten = commands.reduce((sum, command) => sum + linesOf(command).length, 0);
  const hiddenRowsOf = (form: { shown: Shown[] }) => asWritten - form.shown.reduce((sum, entry) => sum + entry.rows.length, 0);
  // A script that fits the limit as written is shown whole. A longer one is cut to the limit, or less if
  // that would leave out one line only, and its sidebar counts the rest (see `keptRows`)
  const collapsed = layout(false, keptRows(asWritten, limit));

  // There is something to open if the collapsed form isn't the script as written. If not, nothing is
  // a click target, whatever the global expanded mode says
  const expandable = collapsed.hidden > 0 || collapsed.shown.some((entry) => entry.joined || entry.cut);
  const isOpen = expandable && view.isOpen(SCRIPT_ID);
  const { shown } = isOpen ? layout(true, Infinity) : collapsed;

  const look: Look = { hot: expandable && view.isHovered?.(SCRIPT_ID) === true };
  // The `$`, then every other row behind the bar
  const contents = shown.flatMap((entry) => entry.rows);
  const contentCut = shown.flatMap((entry) => entry.rowCut);
  const rows = contents.map((row, k) => (k === 0 ? marked(PROMPT, row, style, look) : gutter(row, style, look)));
  // A wrapped `$` row continues behind the bar too, which lights up like the others
  const wrapBar = tint("│", style, look);

  // Open or whole, there are no rows hidden. Collapsed, how many rows of the script as written opening
  // shows that are not shown now: the last row says there is more, and the sidebar how much. (A script
  // that is only cut for the width has none to count: the cut row's own ellipsis says it)
  const last = contents.length - 1;
  const hiddenRows = expandable && !isOpen ? hiddenRowsOf(collapsed) : 0;
  if (hiddenRows > 0) rows[last] = endRow(last === 0 ? prompt(style, look) : dottedBar(style, look), contents[last], style, view, columns, contentCut[last]);

  // The sidebar: how long the call took on the first row, how many rows are left out on the last
  const top = view.took === undefined ? [] : [view.took];
  return { kind: "item", id: SCRIPT_ID, lines: rows, expandable, wrapBar, sidebar: sidebarOf(view, style, look, hiddenRows, top) };
}

/**
 * The call as it is while its arguments are still being written, which is only the command: `$ command`,
 * the rest of a multi-line one behind the bar, as `scriptBlock` shows it, so that the row doesn't change
 * more than it must when the call completes. It has no sidebar: it has nothing to say yet.
 */
export function writingBlock(command: string, style: Style): Item {
  const look: Look = {};
  const body = style.commandBody ?? style.command;
  const lines = command.split("\n").map((line, k) => (k === 0 ? marked(PROMPT, style.command(line), style, look) : gutter(body(line), style, look)));
  return { kind: "item", id: "writing", lines, expandable: false, wrapBar: tint("│", style, look) };
}

// A change's status (git's words) as the display's words, symbols and kinds (which decide the color)
const VERBS = { added: "created", modified: "edited", deleted: "deleted", moved: "moved" } as const;
const KINDS = { added: "created", modified: "edited", deleted: "deleted", moved: "moved" } as const satisfies Record<Change["status"], SymbolKind>;
const SYMBOLS = { added: SYMBOL.created, modified: SYMBOL.edited, deleted: SYMBOL.deleted, moved: SYMBOL.moved } as const;

function changeHeader(change: Change, style: Style, marker: string, look: Look): string {
  // The old path of a move is gone, so it is not linked
  const path = (p: string, link = true) => (style.path ? style.path(p, link) : p);
  const where =
    change.status === "moved" && change.from !== undefined
      ? `${path(change.from, false)} to ${path(change.path)}`
      : path(change.path);
  // The counts in the colors of the symbols that add and remove: green and red. A zero stays dim, so
  // that an edit that only adds doesn't shout `-0`
  const count = (kind: SymbolKind, text: string, n: number) => (n > 0 && style.symbol ? style.symbol(kind, text) : style.dim(text));
  // A note says why there is no diff, and the counts would be zeros. So are those of a plain move
  const counts =
    change.note === undefined && !(change.status === "moved" && change.diff === undefined)
      ? // A created file has nothing removed, so only what was added is shown. (A deleted one is not
        // here: the deleted files are one folded list, see deletedBlock)
        change.status === "added"
        ? ` ${count("created", `+${change.added}`, change.added)}`
        : ` ${count("created", `+${change.added}`, change.added)} ${count("deleted", `-${change.removed}`, change.removed)}`
      : "";
  const note = change.note ? ` ${style.dim(`(${change.note})`)}` : "";
  const verb = VERBS[change.status];
  const label = look.kind && style.label ? style.label(look.kind, verb) : style.verb(verb);
  return marked(marker, `${label} ${where}${counts}${note}`, style, look);
}

/**
 * Whether a line of a diff is a change. The edit tool's display diff (`generateDiffString`) starts
 * an added line with `+`, a removed one with `-`, and an unchanged one or a `...` marker with a space.
 */
const isChange = (line: string) => line.startsWith("+") || line.startsWith("-");

/**
 * One item per changed file: a header line, then its diff. Collapsed, a diff that is longer than the
 * limit is only its changed lines, no unchanged lines around them and no `...` for the skipped ones,
 * as compact as it gets, the sidebar counting the rest. Open, the whole diff. The deleted files are not
 * here, they are one folded line after the others (`deletedBlock`).
 */
function changeBlocks(all: Change[], omitted: number, style: Style, view: View): Block[] {
  const blocks: Block[] = [];
  const deleted = all.filter((change) => change.status === "deleted");
  const changes = all.filter((change) => change.status !== "deleted");
  changes.forEach((change, i) => {
    const id = `file:${change.path}`;
    const full = change.diff ? change.diff.split("\n") : [];
    // The limit is the most rows the collapsed diff takes. A diff that fits is shown whole. A longer one
    // is its changed lines, as many as `keptRows` says, with the count in the sidebar. The collapsed diff
    // is picked from the stored one, which has the context. Picking before the diff is rendered keeps a
    // removed line next to the added one that replaces it, which is what pi's renderer needs to mark
    // the words that changed
    const limit = Math.max(2, view.diffPreviewLines ?? DIFF_PREVIEW_LINES);
    const preview = full.filter(isChange).slice(0, keptRows(full.length, limit));
    const expandable = full.length > limit;
    const isOpen = expandable && view.isOpen(id);
    // The color of its kind, white while the pointer is over it, if there is anything to open
    const look: Look = { kind: KINDS[change.status], hot: expandable && view.isHovered?.(id) === true };
    const marker = expandable ? (isOpen ? CHEVRON.open : CHEVRON.collapsed) : SYMBOLS[change.status];
    const lines = [changeHeader(change, style, marker, look)];
    // The lines of the sidebar: how many more lines a collapsed diff has
    let more = 0;
    const shown = isOpen || !expandable ? full : preview;
    if (shown.length > 0) {
      const text = shown.join("\n");
      const rendered = (style.diff ? style.diff(text, change.path) : text).split("\n");
      lines.push(...rendered.map((line) => gutter(line, style, look)));
      // What expanding shows that the collapsed diff doesn't: its context, and any more changes. Not
      // all of it is more of the change, but it is what there is to see. The last row says there is more,
      // and the sidebar how much
      if (expandable && !isOpen) {
        more = full.length - preview.length;
        lines[lines.length - 1] = endRow(dottedBar(style, look), rendered.at(-1)!, style, view, mainColumns(view, hasSidebar(view) && more > 0));
      }
    }
    // A blank line after an item that has content, to set the next header apart from it. Headers
    // with no content stack without one
    const previous = blocks.at(-1);
    if (i > 0 && previous?.kind === "item" && previous.lines.length > 1) blocks.push({ kind: "spacer" });
    blocks.push({ kind: "item", id, lines, expandable, sidebar: sidebarOf(view, style, look, more) });
  });
  const folded = deletedBlock(deleted, style, view);
  if (folded) {
    const previous = blocks.at(-1);
    if (previous?.kind === "item" && previous.lines.length > 1) blocks.push({ kind: "spacer" });
    blocks.push(folded);
  }
  if (omitted > 0) {
    blocks.push({ kind: "item", id: "omitted", lines: [style.dim(`... and ${omitted} more changed file${omitted === 1 ? "" : "s"}`)], expandable: false });
  }
  return blocks;
}

/**
 * The output, behind the bar under its heading: collapsed, if it is longer than the limit, its first
 * lines, the sidebar saying how many more there are, open, all of it. The first lines, not
 * the last as the stock tool shows: the head of the output reads more naturally.
 */
function outputSection(output: string, style: Style, view: View): { present: boolean; lines: string[]; expandable: boolean; open: boolean; look: Look; more: number } {
  const lines = output.replace(/\n+$/, "").split("\n").map(plain);
  if (lines.length === 1 && lines[0] === "") return { present: false, lines: [], expandable: false, open: false, look: {}, more: 0 };
  // The limit is the most rows the collapsed output takes. Longer output is cut to as many lines as
  // `keptRows` says, and the sidebar counts the rest
  const limit = Math.max(2, view.outputPreviewLines ?? PREVIEW_LINES);
  const kept = keptRows(lines.length, limit);
  const expandable = lines.length > limit;
  const open = expandable && view.isOpen(OUTPUT_ID);
  // White while the pointer is over it, if there is anything to open
  const look: Look = { hot: expandable && view.isHovered?.(OUTPUT_ID) === true };
  const shown = (list: string[]) => list.map((line) => gutter(style.output(line), style, look));
  if (!expandable || open) return { present: true, lines: shown(lines), expandable, open, look, more: 0 };
  const rows = shown(lines.slice(0, kept));
  rows[kept - 1] = endRow(dottedBar(style, look), style.output(lines[kept - 1]), style, view, mainColumns(view, hasSidebar(view)));
  return { present: true, lines: rows, expandable, open, look, more: lines.length - kept };
}

/**
 * What the command did to the project, set apart by a blank line, then the files it read, then what
 * it printed, under a heading, each after a blank line, its lines behind a vertical bar like the
 * other sections' content. Empty when there is none of it.
 *
 * Each item is separate, so a click opens only the diff, the list or the output it lands on.
 */
export function renderBlocks(changes: Change[], omitted: number, output: string, style: Style, view: View, reads: ReadFile[] = []): Block[] {
  const changed = changeBlocks(changes, omitted, style, view);
  const printed = outputSection(output, style, view);
  const blocks: Block[] = changed.length > 0 ? [{ kind: "spacer" }, ...changed] : [];
  // The reads come after the changes and right before the output, in the order the model learns of them:
  // a command that reads a file and edits it did not see the file before it chose the edit. They sit
  // above the output because that is where the contents of what was read are
  const readItem = readsBlock(reads, style, view);
  if (readItem) blocks.push({ kind: "spacer" }, readItem);
  if (printed.present) {
    // A chevron if it can open, a dot if not
    const marker = printed.expandable ? (printed.open ? CHEVRON.open : CHEVRON.collapsed) : OUTPUT_DOT;
    blocks.push({ kind: "spacer" });
    blocks.push({
      kind: "item",
      id: OUTPUT_ID,
      lines: [marked(marker, style.heading("output"), style, printed.look), ...printed.lines],
      expandable: printed.expandable,
      sidebar: sidebarOf(view, style, printed.look, printed.more),
    });
  }
  return blocks;
}

/**
 * A line at the bottom of the call that names the key that opens and closes everything, for a terminal
 * mode where there is no pointer to click with: right-aligned, ending one column in from the edge like the
 * sidebar's text, in its style (dim, italic). It is not part of an item, so nothing reacts to it.
 */
export function hintBlock(text: string, style: Style, view: View): Item {
  const pad = view.width !== undefined && view.measure ? Math.max(0, view.width - COMMAND_MARGIN - view.measure(text)) : 0;
  return { kind: "item", id: "hint", lines: [" ".repeat(pad) + (style.notice ? style.notice(text) : style.dim(text))], expandable: false };
}

/** The blocks as one text, for tests and for places without click handling. */
export function blocksToText(blocks: Block[]): string {
  return blocks.flatMap((block) => (block.kind === "spacer" ? [""] : block.lines)).join("\n");
}

/** How long a command took, as the stock tool writes it: `0.5s`, `1m 5s`, `1h 2m 3s`. */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes < 60 ? `${minutes}m ${rest}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ${rest}s`;
}
