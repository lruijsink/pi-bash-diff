/**
 * wrap: break a line at the width of the row, keeping the prefix, and cut a text to a width.
 *
 * A line of content starts with a gutter bar (`│ ` or the dotted `┊ `), a section header with a marker
 * (`▶ `), and the first row of a script with `$ `. The text of an open header (`▼`) wraps behind the
 * bar, so does that of a `$` when it is given the bar, the others under their text. The row's own
 * wrapping starts the next line at the left edge, which loses the bar and the alignment. Here every
 * row of a line starts with the same bar, or for a header with spaces under the text after its marker.
 *
 * The wrapping is semi-soft: a row breaks after the last whitespace that fits when there is one,
 * and a word too long for a row is cut at the exact column, like a terminal does. No character is
 * dropped or added, the rows joined give the line.
 *
 * No Pi imports: measuring and slicing text with escape codes is injected, so this runs under
 * plain node for tests.
 */

export interface Measure {
  /** The number of columns a text takes, escape codes not counted. */
  width(text: string): number;
  /** `length` columns from column `start`, carrying the escape codes active at `start`. */
  slice(text: string, start: number, length: number): string;
}

const ANSI = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

/**
 * The markers a section header starts with, which is how a header line is told from a plain one: the
 * first visible character is one of these and is followed by a space. render.ts only makes such
 * lines for headers (and the `$` row of a script), and content lines start with the bar instead, so a
 * line of output that happens to start with `+ ` is not mistaken for one.
 */
const MARKERS = "▶▼●±+✕➜$";

/**
 * Ends the styles a cut text carries, so that they don't run into what comes next: foreground color,
 * bold/dim, italic, underline, inverse (the changed words of a diff), strikethrough. Not the
 * background: that is the row's own, and a full reset (ESC[0m) would clear it and leave a hole in it.
 */
export const END_STYLES = "\x1b[22;23;24;27;29;39m";

/**
 * Cut a text, styled or not, to `max` columns with a trailing `...`. A cut can land inside a style
 * (a highlighted word) and pi's slicing leaves it open, so a styled text gets the styles ended before the
 * ellipsis, or the ellipsis and whatever follows would be highlighted too. The ellipsis is plain: it
 * is added after the cut so that the caller can style it (and the text before it) apart.
 */
export function fitText(text: string, max: number, m: Measure): { text: string; truncated: boolean } {
  if (m.width(text) <= max) return { text, truncated: false };
  const cut = m.slice(text, 0, Math.max(0, max - 3));
  return { text: cut + (cut.includes("\x1b") ? END_STYLES : "") + "...", truncated: true };
}

interface Split {
  /** Starts the first row. */
  first: string;
  /** Starts every row after it. */
  rest: string;
  content: string;
}

/** Split a line into its prefix and the content that is wrapped. */
export function splitPrefix(line: string, bar?: string): Split {
  const visible = line.replace(ANSI, "");

  // A gutter line: the bar and its space start every row. The bar is the solid one of content or the
  // dotted one of a notice
  if (visible.startsWith("│") || visible.startsWith("┊")) {
    const space = line.indexOf(" ", line.indexOf(visible[0]));
    if (space < 0) return { first: line, rest: line, content: "" };
    const prefix = line.slice(0, space + 1);
    return { first: prefix, rest: prefix, content: line.slice(space + 1) };
  }

  // A header: the marker and its space start the first row. The rows after it start with spaces of
  // the same width, or for an open item (`▼`) with the bar, since its text is content like the lines
  // under it. The bar is the marker itself with the character replaced, so it has the marker's color
  if (visible.length >= 2 && MARKERS.includes(visible[0]) && visible[1] === " ") {
    const space = line.indexOf(" ", line.indexOf(visible[0]));
    const first = line.slice(0, space + 1);
    // The prompt of a command is followed by the bar the caller gives, which is dim, not the prompt's own style
    const rest = visible[0] === "▼" ? first.replace("▼", "│") : visible[0] === "$" && bar ? `${bar} ` : "  ";
    return { first, rest, content: line.slice(space + 1) };
  }

  return { first: "", rest: "", content: line };
}

/**
 * The last whitespace in a text with something other than whitespace before it, or -1. Breaking
 * inside the indentation would leave a row of only whitespace.
 */
function lastBreak(plain: string): number {
  for (let i = plain.length - 1; i > 0; i--) {
    if (/\s/.test(plain[i]) && plain.slice(0, i).trim() !== "") return i;
  }
  return -1;
}

/** The rows a line takes in a row of `width` columns. A line that fits is one row, unchanged. */
export function wrapLine(line: string, width: number, m: Measure, bar?: string): string[] {
  if (m.width(line) <= width) return [line];
  const { first, rest, content } = splitPrefix(line, bar);
  // Too narrow to leave room for any content
  if (width < m.width(first) + 2) return [line];

  const total = m.width(content);
  const rows: string[] = [];
  let column = 0;
  while (column < total) {
    const prefix = rows.length === 0 ? first : rest;
    const room = Math.max(1, width - m.width(prefix));
    let piece = m.slice(content, column, room);
    let taken = m.width(piece);

    // The cut falls inside a word: break after the last whitespace that fits instead, if there is one
    const more = column + taken < total;
    if (more && !/^\s/.test(m.slice(content, column + taken, 1).replace(ANSI, ""))) {
      const plain = piece.replace(ANSI, "");
      const at = lastBreak(plain);
      if (at >= 0) {
        piece = m.slice(content, column, m.width(plain.slice(0, at + 1)));
        taken = m.width(piece);
      }
    }

    if (taken === 0) {
      column++; // a wide character that doesn't fit the room at all
      continue;
    }
    column += taken;
    rows.push(prefix + piece + (column < total ? END_STYLES : ""));
  }
  return rows.length > 0 ? rows : [line];
}
