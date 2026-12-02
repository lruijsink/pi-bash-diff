/**
 * place: an item as the rows of the screen: its lines wrapped to the main column, and its sidebar beside them.
 *
 * The sidebar can only be attached once the lines are wrapped, since it runs along the rows that the
 * item takes, and a line that wraps takes more of them than it has. So render.ts makes the lines and
 * the styled text of the sidebar, and this puts them together, at the width of the row:
 *
 *     $ This is the main        Took 0.1s
 *     │ content which wraps
 *     │ according to the
 *     ┊ sidebar. ...             +5 lines
 *
 * No Pi imports: measuring and slicing text is injected (wrap.ts), so this runs under plain node for tests.
 */
import { SIDEBAR_GAP, sidebarColumns, type Item } from "./render.ts";
import { fitText, wrapLine, type Measure } from "./wrap.ts";

/**
 * The rows of an item in a row `width` wide. Tabs are written as pi's Text writes them and carriage
 * returns dropped (a progress bar's `\r` would move the cursor). Lines wrap under their prefix, keeping
 * the bar (wrap.ts), which pi's Text would not, to the width the sidebar leaves them, if it has one. Rows
 * are padded to the width, as pi's Text does, since the background of the row is applied to full lines.
 *
 * The sidebar's text is right-aligned in its column, which starts at the same place on every row, and
 * ends one column short of the edge. Its `top` lines are on the first rows and its `bottom` lines on
 * the last. If there are more of them than rows, the `top` lines at the end are left out: the bottom
 * ones say what is not shown, which the top ones don't.
 */
export function placeItem(item: Item, width: number, m: Measure): string[] {
  const { sidebar } = item;
  const columns = sidebar ? width - sidebarColumns(sidebar.width) : width;
  const rows = item.lines.flatMap((line) => wrapLine(line.replace(/\t/g, "   ").replace(/\r/g, ""), columns, m, item.wrapBar));
  const padTo = (row: string, to: number) => row + " ".repeat(Math.max(0, to - m.width(row)));
  if (!sidebar) return rows.map((row) => padTo(row, width));

  const bottom = sidebar.bottom.slice(Math.max(0, sidebar.bottom.length - rows.length));
  const top = sidebar.top.slice(0, rows.length - bottom.length);
  const firstBottom = rows.length - bottom.length;
  return rows.map((row, i) => {
    const text = i < top.length ? top[i] : i >= firstBottom ? bottom[i - firstBottom] : undefined;
    if (text === undefined) return padTo(row, width);
    // Cut to the column if it is wider, and pushed to the right edge of it
    const fitted = m.width(text) > sidebar.width ? fitText(text, sidebar.width, m).text : text;
    return padTo(padTo(row, columns + SIDEBAR_GAP) + " ".repeat(Math.max(0, sidebar.width - m.width(fitted))) + fitted, width);
  });
}
