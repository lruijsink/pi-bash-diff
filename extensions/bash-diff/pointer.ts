/**
 * pointer: knowing when the pointer has left the item that is lit.
 *
 * Pi sends a mouse event only to the component under the pointer, never that it left. A pointer that
 * moves quickly off an item and lands somewhere that isn't ours, or leaves the window, sends us
 * nothing, and the item stays lit. Pi's own viewport sees every raw position, but it consumes the mouse
 * sequences before an extension's input listener does. So this wraps the one method the terminal calls
 * with all raw input, `handleTerminalInput` of the TUI, to see the sequences first and pass them on
 * untouched.
 *
 * That method is not public API: it is the one unsupported thing here, and if Pi changes it the wrap
 * is not installed and nothing happens, which is how it worked before. The sequences are the terminal's
 * (xterm SGR mouse reporting), not Pi's.
 *
 * No Pi imports, so this runs under plain node for tests.
 */

/** The screen rows an item takes, absolute, zero-based, `bottom` excluded. */
export interface ScreenRows {
  top: number;
  bottom: number;
}

/** What the terminal sends when its window loses the focus (focus reporting, which Pi turns on). */
export const FOCUS_OUT = "\x1b[O";

/** A mouse sequence as a position (zero-based, like Pi's events) and what it was. */
export interface RawMouse {
  x: number;
  y: number;
  /** A wheel turn: the content moves under the pointer. */
  wheel: boolean;
}

/** `ESC [ < button ; column ; row M` (or `m` for a release), which are 1-based. */
export function parseMouse(data: string): RawMouse | undefined {
  const match = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
  if (!match) return undefined;
  return { x: Number(match[2]) - 1, y: Number(match[3]) - 1, wheel: (Number(match[1]) & 64) !== 0 };
}

/**
 * Whether raw input means the pointer is not over the lit item any more, or can't be known to be.
 *
 * - A position outside the item's rows. This is the pointer skipping the row, and leaving up or down.
 * - The first or last column. A pointer leaving the window sideways sends nothing once it is out, but
 *   its last position is usually in the edge column. The scrollbar is there too.
 * - A wheel turn, since the content, and so the rows, move under the pointer. The next move lights the
 *   item again if the pointer is on one.
 * - The terminal losing focus.
 *
 * `columns` is the width of the terminal, if known.
 */
export function pointerLeft(data: string, rows: ScreenRows, columns?: number): boolean {
  if (data === FOCUS_OUT) return true;
  const mouse = parseMouse(data);
  if (!mouse) return false;
  if (mouse.wheel) return true;
  if (mouse.y < rows.top || mouse.y >= rows.bottom) return true;
  return mouse.x <= 0 || (columns !== undefined && mouse.x >= columns - 1);
}

/** What `watchInput` needs of the TUI. */
interface InputTarget {
  handleTerminalInput?: unknown;
}

/**
 * Call `onInput` with every piece of raw input before the TUI sees it. Returns how to undo it, which
 * leaves the TUI as it was, or a function that does nothing if the TUI has no such method. Whatever
 * `onInput` does or throws, the input goes on to the TUI.
 */
export function watchInput(tui: InputTarget, onInput: (data: string) => void): () => void {
  const original = tui.handleTerminalInput;
  if (typeof original !== "function") return () => {};
  const wrapped = (data: string) => {
    try {
      onInput(data);
    } catch {
      // Watching the pointer must never cost the user their input
    }
    return (original as (data: string) => unknown).call(tui, data);
  };
  tui.handleTerminalInput = wrapped;
  return () => {
    // Only if it is still ours: another extension may have wrapped it after us
    if (tui.handleTerminalInput === wrapped) tui.handleTerminalInput = original;
  };
}
