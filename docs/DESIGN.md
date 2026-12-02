# bash-diff

Living design doc. Status: first pass done, see [Status](#status) and
[Open items](#open-items).

## What

A Pi extension that shows a `bash` tool call as **what it changed in the
project**, not as a script. Around every command the project is snapshotted with
git, and the difference is shown as the diffs of the changed files, in the edit
tool's format. The script is listed as its commands, one line each, the files it
reads are listed, and the output comes last.

## Why

Models reach for bash for file operations whatever the tools offer, and
prompting against it is unreliable. The dedicated `read`/`edit`/`write` tools
are preferable for clarity (and for safety, which is handled by running the
agent in a sandbox). Clarity is what a person needs: which files did this call
change, and how.

The previous attempt, `bash-inspector`, parsed scripts and mapped commands to
read/edit/write operations. It worked for the common cases and fell over on
everything else (python heredocs, formatters, `git checkout`). This one doesn't
care what the commands were: it looks at the effect, so it applies to every
command and every model. Only reads are still parsed, since a read leaves no
trace to find.

## Principles

- **Display only.** Execution, the description and the output the model sees are
  the stock bash tool's, which stays registered as it is. The extension
  snapshots in the `tool_call` and `tool_result` events and draws the tool with
  `registerToolRenderer`.
- **Effects, not commands.** Changes are never reverse-engineered from the
  script.
- **Leave the repository alone.** See [Snapshots](#snapshots).
- **Best effort.** No snapshot (no git, too slow) means no changes are listed,
  only the commands, reads and output. Never claim more than is known.

## View

```
$ cat f.txt &&                                                  Took 0.1s
│ python3 - <<'PY' ⏎ print(1) ⏎ print(2) ⏎ PY
┊ sed -i '' 's/^4$/four/' f.txt && ...                           +6 lines

▶ edited f.txt +1 -1
│ - 4 4
┊ + 4 four ...                                                   +8 lines

+ created new.py +2
│ +1 print(1)
│ +2 print(2)

✕ deleted gone.txt

● read f.txt

▶ output
│ 1
│ 2
┊ 3 ...                                                         +22 lines
```

Two columns: the **main** one, with the content and its gutter (the marker or
bar that starts each row), and a narrow **sidebar** at the right edge with what
is _about_ the item: see [Sidebar](#sidebar).

### Sections

- **Commands:** the script split on `&&`, `;` and newlines. A `||` fallback
  stays with its command (`cmd || true`). A pipeline is one command. A script
  the parser can't follow (`&`, loops, subshells) is one command. The first row
  is `$ first command`. The rest depends on how much there is, in
  `commandPreviewLines` rows (default 3):
  - **Plain**, when every command fits in the rows as it is written: all their
    lines. Nothing to open, no count. A two-line command stays two lines
    (`$ git status\` and `│   --short`), no `⏎`.
  - **Collapsed**, when it doesn't fit: commands in order, in as many rows as
    there are left (see the rule for how many, under Sidebar). One that fits the
    rows left stays as written. One that doesn't is a single row, its lines
    joined by a dim `⏎` (`cat <<EOF ⏎ x ⏎ EOF`), and that is the only place `⏎`
    is used. A row too long for the width is cut with a dim `...` one column
    before the edge, the connector (`&&`, `;`, `||`, dim) stays after it.
    Commands after the last row are hidden. The sidebar counts (see Sidebar):
    how many rows opening shows, the lines as written less the rows shown. A
    script that is only cut has no lines to count: the row ends with its own
    `...`. There are no chevrons: the count and the dotted bar say it can open,
    and a click on it does.
  - **Open**: every command with all of its lines, long lines wrapped, not cut.
  - Collapsed and open are the whole script. A click on any row, the `$` row
    too, switches between them. Commands are not individually collapsible.
  - Every row after the first is behind a `│` bar, in every form. A command is
    told from the continuation lines of the one before it by weight: the first
    line of each command is bold, its other lines regular. A wrapped `$` row
    continues behind the bar too.
- **The prompt:** there is no `bash` title. The first row starts with `$`, as
  the stock bash tool shows a call (`$ command`), in the title color and bold,
  and white while the pointer is over the script. It is a row of the script like
  the others: a click on it opens or closes the script, and it lights up with
  it.
- **Widths** are only known when the row is drawn, so the script is built then.
- **Reads:** `cat`, `head`, `tail` and `sed -n`, with their ranges, listed after
  the changes and right above the output. That is the order the model learns of
  them in: a command that reads a file and edits it did not see the file before
  it chose the edit, so `read README.md` above `edited README.md` would say it
  did. And the contents of what was read are in the output below. Like the rest
  of the result they appear when the command is done. The parser (`parse.ts`,
  from `bash-inspector`, trimmed to reads) follows quotes, heredocs, `cd` and
  simple variable assignments, so `cd "$REPO" && cat README.md` is understood.
  So are a leading `~` and `$HOME`, since the home directory is passed in
  (`ParseOptions.home`, the extension's `os.homedir()`):
  `sed -n '1,80p' ~/.pi/agent/x.ts` is a read. Under the home directory, and
  outside the working directory, a path is shown as `~/.pi/agent/x.ts`, like the
  stock read tool, and linked to the real file. `~user` and a tilde in an
  assignment are not understood. Anything it can't follow is left out, never
  guessed.
- **Changes** come from the tree diff, in path order. Each file has a header
  (`edited`, `created`, `deleted` or `moved`, with `+added -removed`) and,
  except for deleted files, its diff. Files that are gone are not linked, the
  others are, colored like the stock tools' paths. A renamed file
  (`git diff-tree -M`) is one line, `➜ moved a.ts to b.ts`, with a diff and
  counts only if its content changed too.
- **Diffs:** collapsed, a diff that is longer than `editPreviewLines` rows is
  only its changed lines (`-` and `+`), that many or one fewer, with no
  unchanged lines around them and no `...` for the skipped ones, as compact as
  it gets. The sidebar counts, `+N lines`: how many lines opening shows, the
  context around the changes and any more changes, in both directions. Not all
  of them are more of the change. Open, it is the whole diff: 5 unchanged lines
  around each change, with the leading and trailing `...` when the change is
  mid-file. A diff that fits the limit, whole (a new file of a few lines), has
  nothing more to show and nothing to open. Diffs of earlier calls keep the
  context they were saved with.
- **Output:** the combined stdout and stderr, in the plain text color, under a
  bold, underlined `output` heading with a blank line before it. Collapsed, it
  is at most `outputPreviewLines` rows (default 3) of its first lines, the
  sidebar counting the rest. The tool's `(no output)` placeholder is not shown.
- **Key hint:** in regular mode (`tui.mode`), where the terminal owns the mouse
  and there is nothing to click, a last line names the key that opens and closes
  everything: `Ctrl+O: expand/collapse all`, flush under the last section,
  right-aligned one column in from the edge, dim and italic like the sidebar.
  The key is the one configured for Pi's tool expansion (`app.tools.expand`,
  `ctx.keyText`), capitalized. It is there only if anything can be opened: the
  script, a diff, the reads, the deleted files or the output. It is part of the
  result, so not while the command runs. Fullscreen mode, which has the pointer,
  has no such line.
- **Failed commands** get the same view: what they changed before failing is
  still worth seeing, and the error is the output.
- **Calls in progress** show the command and nothing else, so that the row
  doesn't flicker as things appear and disappear:
  - while the arguments are still being written, the command as it is so far,
    unsplit, with no reads (splitting it would change with every token: a
    heredoc is one command until its end is written, then two);
  - while the command runs, the commands and reads as in the finished view, but
    no result: not the stock streaming output and not its elapsed-time line.

  The output and the changes, and how long it took, all appear at once when the
  command is done. The cost is no live output from a long-running command.
  Without a snapshot the result has the output only, under the same commands.

### Markers and colors

Colors come from the theme, the ANSI ones in the default theme.

| Marker  | Meaning                                      | Color                                      |
| ------- | -------------------------------------------- | ------------------------------------------ |
| `●`     | read                                         | blue (`mdLink`)                            |
| `±`     | edited                                       | yellow (`warning`)                         |
| `+`     | created                                      | green (`success`)                          |
| `✕`     | deleted                                      | red (`error`)                              |
| `➜`     | moved                                        | dim                                        |
| `●`     | the output with nothing to open              | dim                                        |
| `$`     | the first row of the script                  | title color, bold                          |
| `◆`     | a command of an open script, nothing to open | dim                                        |
| `▶` `▼` | an item a click can open, collapsed or open  | dim, or the color of its kind for a change |

- The commands of a script with nothing to open after the first have no marker:
  their text is indented to line up with the first, after the `$`. The circle is
  a read's symbol, blue, and the output's, dim.
- The chevron and the gutter bar of a change have the color of its symbol: a
  long edit is a yellow `▶` and a yellow bar, a new file a green one. The
  chevrons, dots and bars of commands and output are dim.
- **Gutter:** the content under a header (the rest of a command, a diff, the
  output) is behind a continuous vertical bar, `│ `. Without it a chevron header
  lines up with its content and the two are hard to tell apart.
- **Reads** are one item, a single line: `read a.md, b.ts, long/pa... (1 more)`.
  The paths that fit are listed in order, the one that doesn't is cut with an
  ellipsis (unless under 8 columns are left, then it goes under the count), the
  rest are counted. It opens exactly when the line is cut off: a list that fits
  whole has nothing to open and gets `●`. Open, it is `▼ read a.md` and one path
  per line behind a blue bar, lined up under the first, each cut to the row if
  it is still too long (so a single path that is too long opens to the same
  line). The link of a cut path covers the text before the ellipsis, not the
  grey `...`.
- **Read ranges** are written as the stock read tool writes them,
  `README.md:5-9`, with the range in yellow and outside the link. An offset
  alone is `README.md:30`, as the stock tool writes it. The stock tool has no
  form for the last N lines of a `tail`, which needs the file's length: they are
  `README.md:-5`.
- **Deleted files** are one folded line like the reads, after the other changes:
  `✕ deleted a.ts, b.ts`, with `(N more)` and a chevron when it doesn't fit, and
  one file per line when open. Not linked, the files are gone, and without line
  counts: the snapshot doesn't even read them. A folder deleted whole (every
  file it held, at least two, and the folder is gone from disk) is one entry,
  `docs/ (12 files)`, not a line per file. Only the top folder of nested ones is
  shown.
- **Counts:** `+X` is green and `-Y` red in the header of an edit. A zero stays
  grey. A created file shows only `+N`.
- **Ellipses** that mark a cut (command or path) are grey, like the sidebar's
  text, and outside the link of a path.

### Sidebar

The right-hand column: text only, no markers or bars of its own. The script, a
cut diff and a cut output have one. An item that has nothing to say there
(nothing cut, a call with no duration) has none and takes the whole row, and so
do the reads, the deleted files and the `... and N more changed files` line.

```
$ This is the main        Took 0.1s
│ content which wraps
│ according to the
┊ sidebar. ...             +5 lines
```

- **Place:** its text is right-aligned, ending one column in from the edge,
  directly after the main column (no gap of its own, the column is as wide as
  its longest text). The column starts at the same place for every item that has
  one, and is as wide as the widest thing it can hold, `+99999 lines` or
  `Took 99m 59s` (12 columns), so it is the same for the script (drawn by
  `renderCall`) and the result (`renderResult`), which can't see each other:
  both compute it alone. A row that would leave the main column fewer than 24
  columns has none at all (under 37 columns), and neither does a view without a
  width.
- **Lines:** _top_ lines run down from the first row, _bottom_ lines up from the
  last. The script's top line is how long the call took, `Took 0.5s`, and its
  bottom line, like that of a cut diff or output, is `+N lines`: how many lines
  opening shows that aren't shown now. A call saved before durations were
  recorded has no duration, and while the command runs there is none yet. All of
  it is dim and italic. There is no text for the key that opens things: the
  dotted bar, the `...` and the count say there is more, and a click or the
  expand key (Ctrl+O by default) opens it.
- **Not enough rows:** when an item has fewer rows than lines, the bottom ones
  are kept, then the top ones in order. A script of one row (`$ ls`) shows
  `Took 0.5s`, one collapsed to a single row (a heredoc) only `+N lines`.
- **Script:** whether it has a sidebar depends on what it says, and what it says
  on how wide the main column is (a row cut for the width can leave out rows
  that the whole row doesn't), so it is built with the whole row first, and
  again with the sidebar's room if it came out with one. A script with no
  duration is cut at the whole row until rows are left out.
- **Wrapping** in the main column avoids the sidebar: lines wrap to the width it
  leaves. A row that is cut (collapsed script or diff) is cut to that width too.
- **Cut items:** the last row ends with a dim `...` (the content stops there),
  and its bar is the dotted `┊` (light quadruple dash vertical) instead of `│`,
  in the same color. A last row too long for the room is cut more, and its own
  ellipsis serves: `┊ printf '# Example...'`.
- **Hover:** the item's markers and bars turn white, and so does the bottom
  line, `+N lines`. The top line doesn't: it is about the call, not the item.

### Interaction

- **Click** opens or closes one item: the script (from any of its rows, the
  first too), the reads list when it doesn't fit its line, a diff with more to
  show, or the output when it is longer than its limit. Each is a separate
  component, so a click only affects the one it lands on. Nothing is open by
  default.
- **The expand key** (Pi's global expanded mode, `app.tools.expand`: Ctrl+O by
  default, or whatever the user rebinds it to) opens every item at once and
  closes them all again. It forgets what was clicked, so it is a clean switch.
  Nothing hardcodes the key: the hint under a result asks Pi for it
  (`ctx.keyText`) and is left out if the key is unbound. "Ctrl+O" elsewhere in
  this document means that default.
- **Hover:** the markers and the bar of an item that can open turn white while
  the pointer is over it, in the sidebar too, and so does its `+N lines`. For
  the script that is every row of it, the `$` row too, which turns its `$`
  white. Items with nothing to open don't react.
- A click on anything else (a blank line) does nothing. Every component of the
  row handles the click itself, since a click nobody handles toggles Pi's
  expanded mode for the row.

Two sources feed one hover state, each for what it can tell. Pi's event for a
component says the pointer is on one of our items, and which: it is Pi's own hit
test of the layout, so it is right however the transcript has scrolled or grown,
and lighting an item only on it means a stale position can never light the wrong
thing. It never says the pointer left, though, and a pointer that skips our rows
or leaves the window sends us nothing. The raw input says where the pointer is,
always, so it ends the highlight (`pointer.ts`): the terminal's mouse sequences
carry every position, and the highlight ends when one is outside the rows of the
lit item, in the first or last column (a pointer leaving sideways has its last
position there), on a wheel turn (the rows move under it), or when the terminal
loses focus. See Pointer events for how the input is reached. Over anything else
of ours (another item, a blank line) Pi's event ends it too, which is also what
does it if the raw input can't be reached. What this cannot see is a pointer
that leaves through the side without a last position in the edge column (a very
fast flick): it stays lit until the next input. Hover needs the terminal's
all-motion mouse mode, which Pi turns off under tmux, screen and zellij: there
it is clicks only.

### Wrapping

Semi-soft. A long line breaks after the last whitespace that fits, and a word
too long for a row is cut at the exact column, like a terminal does. No
character is dropped: the rows joined give the line. Every row of a line keeps
its prefix: the bar for content, spaces under the text of a header after its
marker. The text of an open header (`▼`, e.g. a command opened in full) wraps
behind the bar, in the marker's color, like the lines under it. The row's own
wrapping breaks at words but starts the next line at the left edge, which loses
the bar, hence `wrap.ts`. Styles carry over to the next row, and a cut row ends
its styles so they don't run into the prefix. Tabs are 3 spaces, as in Pi.

## Configuration

Options are read from JSON files. Pi has no options API for extensions: its docs
put user-level files in the agent directory (`getAgentDir()`, `~/.pi/agent` by
default) and project-level ones in `.pi/` of the working directory
(`CONFIG_DIR_NAME`), which are only to be honored once the project is trusted
(`ctx.isProjectTrusted()`). So:

1. `~/.pi/agent/bash-diff.json`, read when the extension loads;
2. `<project>/.pi/bash-diff.json`, over it, read when the session starts and
   only if the project is trusted.

`/reload` reads both again. Every key is optional, a file only holds what it
changes:

```json
{
  "commandPreviewLines": 3,
  "editPreviewLines": 5,
  "outputPreviewLines": 3
}
```

| Option                | Default | What                                                                                                                    |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `commandPreviewLines` | 3       | The most rows the collapsed script takes, at least 2. A command with more lines than the rows left is one row with `⏎`. |
| `editPreviewLines`    | 5       | The most rows a collapsed diff takes, at least 2, for edits and new files.                                              |
| `outputPreviewLines`  | 3       | The most rows the collapsed output takes, at least 2.                                                                   |

A value is a whole number of rows, at least the fewest in the table above: a cut
item keeps at least two rows, and what it leaves out must be at least two lines.
A wrong value, an unknown key (a typo) or a file that isn't JSON is ignored, and
Pi shows a warning saying which. Never an error: the extension keeps working
with the defaults. The code is `config.ts`, the options reach `render.ts`
through the view (`commandPreviewLines`, `diffPreviewLines`,
`outputPreviewLines`), so rendering stays free of file access.

## Snapshots

`snapshot.ts`. The working tree is hashed into a git tree object before and
after the command, and the trees are diffed with `git diff-tree`.

- `GIT_INDEX_FILE` points at a **copy** of the real index. Git's stat cache is
  kept, so only files that changed are hashed, and the real index is untouched.
- `GIT_OBJECT_DIRECTORY` points at a temporary directory, with the repository's
  objects as `GIT_ALTERNATE_OBJECT_DIRECTORIES`. New blobs go to the temp dir,
  so `.git` is not written to. The directory is removed afterwards.
- `git add -A` into that index covers modified, deleted and untracked files, and
  respects `.gitignore`. Changes that were already there before the command are
  in both trees, so they are not attributed to it.
- The diff is made from the blobs with Pi's `generateDiffString`, with 5 lines
  of context. Binary files (a NUL in the first 8000 bytes), files over 1 MB,
  submodules and mode-only changes are listed with a note instead of a diff.
- **Limits:** 100 files listed (the rest are counted), 400 000 characters of
  diff stored, 5 seconds per git command. Past a limit the call is shown without
  the part that didn't fit, or with no changes listed if the snapshot failed.
- Tested to leave the index, refs, objects and staged state unchanged. A
  snapshot takes about 20-90 ms on the repositories under `~/code`.

The diffs are stored in `result.details.bashDiff`. The model never sees
`details`, and a reloaded session renders them again.

## Design decisions

The choices that aren't obvious from the code, with their reasons. Most were
found the hard way.

**Snapshots**

- _The stock tool stays registered._ The extension used to re-register `bash`
  with a wrapped `execute`, a copy of the tool that froze its description,
  schema and truncation at what `createBashToolDefinition` returned. Pi has
  `registerToolRenderer` for the drawing, and the `tool_call` (before: the first
  snapshot, kept by call id) and `tool_result` (after: the diff, returned as
  `details`, merged with the stock ones, since a returned `details` replaces
  them) events for the rest. A call that is blocked or aborted gets no result,
  so `tool_execution_end` and `session_shutdown` let go of its snapshot. The
  renderers fall back to the stock ones for a call with no command yet. The
  snapshots are a little further from the run than inside `execute`. On a Pi
  without `registerToolRenderer` the extension does nothing.
- _Trees, not `git diff`._ A tree is the working tree as it is, untracked files
  included, made without staging anything or touching a ref. Two trees diff
  against each other, so uncommitted work from before the command is in both and
  isn't blamed on it.
- _A copy of the index and a temp object directory._ The copy keeps git's stat
  cache (otherwise the first snapshot hashes everything); the temp directory
  with the real objects as an alternate keeps `.git` unwritten.
  `GIT_OPTIONAL_LOCKS=0` keeps the real index from being refreshed or locked
  under the user's own git.
- _Never fail the command._ Every git call is time-limited and returns null on
  failure. A bad snapshot costs the change list, not the call.
- _Diffs are stored, not recomputed._ The repository can have moved on by the
  time a session is reloaded, and the temp objects are gone. So
  `details.bashDiff` holds the display diff. Stored with 5 lines of context so
  that the open view needs nothing more, and the collapsed view is picked from
  it.
- _The built-in reports a failed command as a result, not an exception_, so a
  failed command gets its changes too. That is deliberate: they are often the
  point (a formatter that changed files and then failed).

**What is parsed**

- _Reads only._ A read leaves no trace in the working tree. Everything else is
  found by effect, so it never depends on the script's shape.
- _Give up loudly._ The scanner claims a read only for literal arguments in a
  structure it follows. A wrong read line claims a file was read, which is worse
  than a missing one. Hence `&`, loops, subshells and unknown variables make a
  script one command with no reads. A `||` doesn't split: it is a guard
  (`|| true`, `|| exit 1`), so the fallback stays on the command's line. It may
  not run, so it claims no reads, and a `cd` or variable there is unknown
  afterwards. So is the directory after a `cd` that a `||` follows, since it may
  have failed, except for `|| exit`.
- _Variables are followed_ because `REPO=...; cd "$REPO" && cat README.md` is
  what models write. Expanding an unquoted value that has whitespace or a glob
  character is refused, since the shell would split or expand it.

**Rendering**

- _Items, not a block of text._ Each command, diff and the output is its own
  component: a click, ctrl+O and the pointer act on one item. A text with
  clickable regions would need hit-testing of wrapped lines.
- _Cut plain text before styling it._ pi's `truncateToWidth` emits a full reset
  (`ESC[0m`) before its ellipsis, which also clears the row's background, so the
  `...` showed on the terminal's own color. Cutting the plain text and adding
  the ellipsis before the style is applied avoids any reset. The same reason
  makes wrap.ts end a cut row with a foreground-only reset.
- _Our own wrapping._ pi's `Text` wraps at words and starts the next line at the
  left edge, which loses the gutter bar. `wrap.ts` keeps the prefix, and breaks
  at whitespace when it can, at the column when it can't.
- _Diff context is chosen in two places._ Stored: 5 lines (the open view). Shown
  collapsed: only the `-` and `+` lines of that. They are picked from the plain
  diff before pi's renderer sees it, so a removed line stays next to the added
  one that replaces it and the changed words are still marked.
- _The count is in the sidebar, and hides at least two lines._ A row of its own
  costs a row, and a count of a single line would take the row that line could
  have had. In the sidebar it costs none. The limit N is the most rows shown.
  Longer content shows N rows if that leaves at least two lines out, else N-1
  (`keptRows`): never 6 rows for a limit of 5, never "+1 line". The same for the
  script, diff and output. The fewest limit is 2. Not for the lists of files
  (`(1 more)`), which are one line.
- _The sidebar counts lines, and says nothing about clicking._ For a diff the
  hidden lines are mostly unchanged context, in both directions, so "+6 lines"
  is not all more of the change, but it is how much opening shows.
- _A sidebar instead of text folded into the rows._ The count and the duration
  were once written into the last or first row, which meant cutting the content
  to make room, with a degradation order between them. In their own column the
  content only has to wrap, and what is about the item is always in the same
  place. It costs about 13 columns, so a terminal under 37 columns has none (and
  the `...` and the dotted bar still say a cut item goes on). Wrapping is done
  before the sidebar is attached (`place.ts`), since its rows are the rows of
  the wrapped item.
- _The sidebar is as wide for every item, from the key alone._ The script and
  the result are drawn by different components and can't see each other's
  content. The width is the widest text any of them can hold, so each computes
  it alone and agrees.
- _Output shows its first lines_, unlike the stock tool, which shows the last.
- _Pi's events light, the raw input unlights._ The raw input could light too if
  the rows of every item were known on the screen, but the only authority on
  that is Pi's layout (`currentLayout`, `getLayoutBoxesAt`, neither public), and
  our own record of it goes stale whenever the transcript scrolls or grows above
  us: a stale row could light the wrong item under a pointer that is over
  another message. Pi's event for a component is exact about where the pointer
  is on us. Leaving is the case it can't see, and the raw input can. The first
  row of the script was inert before, so that the pointer leaving it upward
  ended a highlight; the raw input does that now, and it lights like the rest.
  If the raw input is not reached (Pi changed), a pointer that skips our rows
  leaves the highlight on until it touches another part of ours.
- _No text for the key._ The duration was followed by `Ctrl+O: expand`, which
  needed the script to know whether the result had anything to open (a state
  shared with `renderResult`). The count, the `...` and the dotted bar say it,
  and Pi's own hints name the key, so it was dropped. Below the last item of the
  result there is nothing of ours, so a pointer leaving downward from it relies
  on the raw input.
- _The script is one item_, `$` row to last row, and `ItemRows` sends the
  pointer to the item whose rows it is over.
- _`⏎` only where the rows run out._ Joining a command's lines into one row
  hides its structure, so it is only done for a command that can't be shown as
  written in the rows left. A two-line command in a short script is shown as two
  lines.
- _Collapsed commands have no chevrons._ The bar behind the rows and the count
  say there is more, the same as for diffs and output, and the first row is the
  `$` a call starts with, as in the stock tool, not a marker to click.
- _Every part swallows clicks._ A click nobody handles reaches the tool row,
  which toggles pi's expanded mode for that row: the whole result would flip to
  a different state because the user clicked a blank line.
- _Ctrl+O resets what was clicked._ It would otherwise be unpredictable which
  items it opens or closes. A click after it is relative to what is shown.

**Tooling**

- _Plain node runs the tests_ (type stripping), so the pure files avoid syntax
  it can't strip (constructor parameter properties, enums) and import with
  `.ts`. They take pi's text measuring through parameters instead of importing
  it.
- _The headless harness_ resolves pi's packages with a module hook, mounts the
  real `ToolExecutionComponent` and sends mouse events to it. It is how the look
  and the interaction were iterated without a terminal.

## Pointer events

What Pi gives an extension, from its docs (`tui.md`, `extensions.md`) and the
`pi-tui` code, for the question of seeing the pointer outside the tool row:

- **Documented:** a component's `handleMouse(event)`, called in fullscreen mode
  only, for the component under the pointer. Events: `press`, `release`, `move`,
  `drag`, `click`, `wheel`, with coordinates local to the component and absolute
  (`screenX`, `screenY`). `MouseRegion` wraps a component to add it. The result
  can set `handled`, `capture`, `focus`, `render`. No hook for the pointer
  elsewhere. In regular mode the terminal owns the mouse, so every interaction
  needs a keyboard path too (ctrl+O here).
- **Raw input:** `ctx.ui.onTerminalInput` (`tui.addInputListener`) sees raw
  data, but the viewport's own listener is registered first, in the constructor,
  and consumes every mouse sequence, so a listener never sees one.
- **`capture: true`** on a `move` makes the viewport send every following mouse
  event to that component, wherever the pointer is, with local coordinates,
  which would show the pointer leaving. But it lasts until a button release: the
  next click anywhere goes to us, not to what was clicked, and there is no way
  to give it up or pass the click on. Not usable.
- **What is done** (`pointer.ts`, wired in `index.ts`): the terminal calls
  `tui.handleTerminalInput(data)` with all raw input, through the instance. A
  widget factory (`ctx.ui.setWidget`, documented) is given the `tui`, so at
  `session_start` a widget is set to get at it and removed at once, and
  `handleTerminalInput` is wrapped on the instance. The wrap sees every sequence
  first, checks it against the rows of the lit item, and passes it on unchanged.
  Whatever the check does or throws, the input goes on, and `session_shutdown`
  puts the original back.
- **What it depends on:** the name `handleTerminalInput` and the terminal
  calling it through the instance, which is not public API. If Pi changes that,
  the wrap is not installed (or sees nothing) and the highlight ends the way it
  did before: when the pointer is over another part of ours. The sequences
  themselves (xterm SGR mouse reporting, focus reporting) are the terminal's.
- **Where the rows are:** each mouse event Pi gives a component has the pointer
  both in the component (`y`) and on the screen (`screenY`), so where the
  component starts is known, and the lit item's rows are placed from it, updated
  each time the pointer is over it.

## Open items

Next up:

- **Files outside the repository and gitignored files.** Both are invisible now:
  a `.env` change, build output, a file written to `/tmp`. Best-effort options:
  a stat-and-hash snapshot of a configured list of extra paths, `git add -Af`
  for ignored files under size and count limits, or watching the paths a
  command's arguments name. Needs a decision on what is worth the cost.
- **Git operations.** Not tested yet, and likely edge cases: `checkout`,
  `switch`, `reset --hard`, `stash`, `merge`, `rebase` and `pull` rewrite many
  files at once (a huge diff, possibly over the 100-file limit); `commit` and
  `add` change nothing in the working tree and should show nothing; hooks that
  rewrite files; `core.autocrlf` and other filters changing what `git add`
  hashes; worktrees and submodules; case-insensitive file systems; Git LFS
  pointers; an unborn branch with no commits.
- **More config options.** The file exists (see Configuration), with three
  options. Candidates for more:
  - unchanged lines around a change when open (5), the margin before the right
    edge where commands are cut (1), whether Took is shown, the width below
    which the sidebar is dropped;
  - the markers (`●`, `±`, `+`, `✕`, `➜`, the chevrons, the bar) and the theme
    color of each kind, or the highlight on hover;
  - the snapshot limits: files listed (100), diff characters stored (400 000),
    blob size (1 MB), git timeout (5 s), and an off switch for the snapshots;
  - extra paths to snapshot, once the outside-the-repo item above is decided.

Known limits and ideas:

- **Hover** stays on if the pointer leaves through the side from a column other
  than the edge one, or if Pi stops calling `handleTerminalInput` the way it
  does (see Interaction, Pointer events).
- **Several bash calls running at once** in one turn would see each other's
  changes, since the snapshots overlap.
- **Changes made by background processes** after the command returns are missed.
- **A huge tree** (a snapshot over 5 seconds) is skipped for that call.
- **Copies and `mkdir`** are not detected: git sees a copy as a new file
  (finding copies means comparing against every file), and an empty directory
  not at all.
- **Reads the parser can't follow:** pipelines (`cat a | grep x`), commands
  after a `||`, loops, `$(...)`, interpreter scripts (`python3 -c "open(...)"`).
  They show only in the command and the output.
- **Truncated output:** the output shown is the text the model gets, so when the
  stock tool truncated it, that includes its footer with the path of the saved
  full output. The stock renderer hides that footer and shows a warning instead.
- **Long output** is counted in logical lines, not wrapped ones.
- **macOS and Linux only.** The parser resolves `cd` and `~` with POSIX paths,
  since the commands it reads are shell commands. On Windows (`C:\...` working
  directories) a path that should be shown relative to the working directory is
  shown as written, and nothing fails. Untested there.
- **A newline in the repository path** breaks the one `git rev-parse` call that
  reads the root, index and objects paths line by line (`snapshot.ts`). The
  snapshot is then skipped for the call, so no changes are listed.

## Files

The sources are in `extensions/bash-diff/`, the tests in `test/`, the tools in
`dev/`.

- `index.ts`: the snapshot events around the stock `bash`, and the renderers for
  it (`registerToolRenderer`, with `renderCall` and `renderResult`). The row
  component (`ItemRows`): clicks, hover, wrapping.
- `parse.ts`: the commands of a script and the files they read. No Pi imports.
- `config.ts`: the options and their JSON files (see Configuration). No Pi
  imports.
- `pointer.ts`: reading the terminal's raw mouse input to tell that the pointer
  left the lit item, and the wrap that gets it. No Pi imports.
- `snapshot.ts`: the git snapshots and the tree diff. No Pi imports.
- `wrap.ts`: wrapping with the prefix kept. No Pi imports.
- `place.ts`: an item as screen rows: its lines wrapped to the main column, the
  sidebar attached along the rows. No Pi imports.
- `render.ts`: the script, changes, reads and output to lines. No Pi imports,
  colors come from a `Style`.
- `test/*.test.ts`: unit tests, one per module above (`pointer.ts` included).
- `dev/render.ts`: renders a call through Pi's real tool row, headless.
- `dev/load.ts`: imports every source file with Pi's own loader (jiti), which is
  stricter than node's type stripping: a type imported under the name of a class
  passes the tests and fails to load in Pi.

## Testing loop

```
# From the repository root

# Unit tests, plain node (type stripping), no Pi needed. Real git repositories in temp dirs.
npm test

# Whether Pi's loader accepts the files. Run it after any change to imports or declarations:
# node's type stripping does not see what jiti's Babel pass rejects (a duplicate declaration).
npm run load

# The real look, through Pi's own ToolExecutionComponent and theme. The command runs
# for real in the current directory, which has to be a scratch git repository.
node dev/render.ts 'echo hi >> f.txt'
node dev/render.ts 'seq 1 30' --click=1          # after a click on the 1st sidebar count (`+N lines`)
node dev/render.ts 'seq 1 30' --expanded         # Pi's ctrl+O mode: every item open
node dev/render.ts 'seq 1 30' --click-line=read  # a click on a line: nothing happens
node dev/render.ts 'seq 1 30' --hover-line=output,Took  # the pointer over lines, in turn
node dev/render.ts 'seq 1 30' --fullscreen         # pi's fullscreen mode: no key hint line (regular is the default here)
node dev/render.ts 'seq 1 30' --writing           # the call while its arguments are being written
node dev/render.ts 'seq 1 30' 'partial' --running # the call while the command runs
node dev/render.ts 'seq 1 30' --width=40         # wrapping at another width

# In the TUI: `pi -e ./extensions/bash-diff/index.ts`, or install the repository as a package
# (`pi install .`) and /reload after edits.
```

The headless render has no text attributes (bold, underline) and no real pointer
events, so those are checked in the TUI.

## Status

- First pass done and reviewed by the user in the TUI: snapshots, commands,
  reads, diffs, output, clicks, ctrl+O, hover, wrapping.
- Unit tests cover the parser, snapshots (against real repositories), rendering,
  wrapping and the config files.
- Changed since that review, checked headless only (not yet in the TUI): the
  script's collapsed and open forms, the sidebar (top and bottom lines, absent
  when empty, wrapping beside it), reads after the changes, folded deleted files
  and folders, the config file, the raw pointer watch (driven through a fake
  TUI; the real terminal's behavior at the window edge and a flick across the
  rows need a look in the TUI).
- Not yet checked: git operations (above), a very large repository.
- `numbered-read.ts` and `edit-by-model.ts` are separate extensions and are not
  affected.
