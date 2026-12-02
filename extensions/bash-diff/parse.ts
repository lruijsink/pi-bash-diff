/**
 * parse: the commands of a bash script, and the files they read, best effort.
 *
 * Only reads (`cat`, `head`, `tail`, `sed -n`) are classified: what a command changed is found by
 * diffing the project (see snapshot.ts), but a read leaves no trace to find. Pure, no Pi imports.
 *
 * Whenever something is not understood there are no reads for it, and when the script's structure
 * is not understood at all (`&`, loops, subshells) it is one command with no reads. A `||` is
 * understood: what follows it may not run, so it is shown but claims no reads, and stays with the
 * command it guards. The rule: never claim more than the
 * command does, so reads need literal arguments. The scanner follows quotes, heredocs, `cd` and
 * simple variable assignments, so `cd "$REPO" && cat README.md` is understood.
 *
 * This is a small hand-written scanner, not a shell parser, and that is the point: it understands
 * the shapes models write most (`a && b`, `a; b`, heredocs, quoted paths) and gives up loudly on the
 * rest. A wrong read line is worse than a missing one, since it claims a file was read.
 *
 * Two passes. `scan` splits the script into segments (commands) with their words, redirects and
 * heredocs, and rejects structure it can't follow. `classifyAll` then decides, per segment, which
 * files it reads, tracking the directory `cd` has moved to.
 */
import { posix } from "node:path";

export interface Read {
  /** Relative to the working directory when inside it, `~/...` under the home directory, absolute otherwise. */
  path: string;
  /** As the stock read tool writes it after the path: `1-20`, `30` (from line 30), `-5` (the last 5 lines). Absent for a whole file. */
  range?: string;
}

/** What the parser makes of a segment: the files it reads, and nothing else is tracked. */
type Op = Read & { kind: "read" };

interface Segment {
  /** The command as written, a heredoc body and its terminator included. */
  source: string;
  /**
   * The operator after it: what joins it to the next command. A newline is "". `||` only before the
   * fallbacks are merged into the command they follow, see parseScript.
   */
  connector: "&&" | "||" | ";" | "";
  /** The command has a heredoc, so its source is more than one line of the script. */
  heredoc: boolean;
  ops: Op[];
}

/** A command of the script as written, and what joins it to the next one. */
export interface Command {
  /** A heredoc body and its terminator are included, and a `|| fallback` after the command. */
  text: string;
  /** `||` only after a command with a heredoc, whose fallback is then a command of its own. */
  connector: "&&" | "||" | ";" | "";
}

export interface Parsed {
  /** The commands in order. Split on `&&`, `;` and newlines, a pipeline is one, a `|| fallback` stays with its command. */
  commands: Command[];
  /** The files they read, in order and without repeats. */
  reads: Read[];
}

export interface ParseOptions {
  /** Working directory, paths inside it are shown relative. */
  cwd?: string;
  /**
   * The home directory, for the words that mean it: a leading `~`, and `$HOME`. Without it those are
   * not understood and claim no read. Paths inside it (and outside the working directory) are shown as `~/...`.
   */
  home?: string;
}

interface Word {
  /** The word after quotes and escapes are removed, and known variables expanded. */
  value: string;
  /**
   * Contains an expansion the parser can't evaluate: an unknown `$`, backtick, glob, brace, a `~` it
   * can't expand (`~user`, or any when the home directory isn't known). The word's value is then not the
   * argument the command gets, so nothing may be claimed of it.
   */
  unsafe: boolean;
}

interface Redirect {
  fd: number;
  op: ">" | ">>" | "<" | ">&" | "<&";
  target: string;
  unsafe: boolean;
}

interface Heredoc {
  body: string;
  /** An unquoted delimiter expands `$`, backticks and backslashes in the body. */
  unsafe: boolean;
}

interface RawSegment {
  start: number;
  end: number;
  words: Word[];
  redirects: Redirect[];
  heredoc?: Heredoc;
  pipelined: boolean;
  /** Something around the command is not understood: here-string, `VAR=x cmd`. */
  unsafe: boolean;
  /** Where the heredoc body starts and where its terminator line ends, when there is a heredoc. */
  bodyStart?: number;
  sourceEnd?: number;
  /** Only variable assignments (`VAR=x`, `export VAR=x`). They are remembered, see `scan`. */
  assignment?: boolean;
  /**
   * It may not run: it follows a `||` (up to the next `;` or newline), so it runs only if what is
   * before failed. It is shown as a command, but claims no reads and its `cd` or variables are unknown.
   */
  conditional: boolean;
  connector: "&&" | "||" | ";" | "";
}

/**
 * A first word that starts compound syntax: what is inside (`for f in a b; do cat $f; done`) runs
 * zero or many times, or only on some condition, so a read there can't be claimed. The whole script
 * is then one command.
 */
const COMPOUND = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "{", "}", "!", "time", "coproc"]);

const WORD_END = new Set([" ", "\t", "\n", ";", "&", "|", "<", ">", "(", ")"]);

/**
 * Split a script into raw segments, or null when its structure is beyond this parser: `&`
 * (background), `;;`, parentheses (subshells, `$(...)`), compound commands,
 * unterminated quotes or heredocs, a dangling `&&`. A pipeline stays one segment.
 */
function scan(s: string, home?: string): RawSegment[] | null {
  const segments: RawSegment[] = [];
  // Whether the segments being read follow a `||`, see RawSegment.conditional
  let conditional = false;
  const fresh = (start: number): RawSegment => ({
    start,
    end: start,
    words: [],
    redirects: [],
    pipelined: false,
    unsafe: false,
    conditional,
    connector: "",
  });
  let cur = fresh(0);
  let i = 0;
  // Heredocs whose body has not been read yet. A heredoc's body starts on the line after the one it
  // is opened on, which may hold more commands (`cat <<EOF && cat b`), so it is read at the newline
  const pendingHeredocs: Array<{ seg: RawSegment; delimiter: string; quoted: boolean; stripTabs: boolean }> = [];

  // Variables set earlier in the script with a literal value. Execution follows source order,
  // since `&` and compound commands are rejected, and what follows a `||` is marked conditional, so
  // a later `$VAR` can be expanded.
  const vars = new Map<string, string>();
  // `$HOME` is known when the home directory is, until the script sets it itself
  if (home) vars.set("HOME", home);

  /**
   * A reference to a known variable at `at`: `$NAME` or `${NAME}`. Only the plain forms: `${A:-x}`,
   * `$1`, `$(...)` and the like are not references to a variable the script set, so they stay unsafe.
   */
  const reference = (at: number): { value: string; length: number } | null => {
    const m = /^\$(?:(\w+)|\{(\w+)\})/.exec(s.slice(at, at + 80));
    const value = m ? vars.get(m[1] ?? m[2]) : undefined;
    return m && value !== undefined ? { value, length: m[0].length } : null;
  };

  /**
   * The assignments of a segment made of nothing else, or null. `VAR=x cmd` is not one: it only sets
   * the variable for `cmd`, and `cmd` is then not understood either.
   */
  const assignments = (seg: RawSegment): Array<[string, string]> | null => {
    if (seg.pipelined || seg.redirects.length > 0) return null;
    const words = seg.words[0]?.value === "export" ? seg.words.slice(1) : seg.words;
    if (words.length === 0) return null;
    // `=~` and `:~` would expand a tilde in an assignment, which the parser doesn't follow
    if (words.some((w) => w.unsafe || !/^[A-Za-z_]\w*=/.test(w.value) || /[=:]~/.test(w.value))) return null;
    return words.map((w) => [w.value.slice(0, w.value.indexOf("=")), w.value.slice(w.value.indexOf("=") + 1)]);
  };

  /**
   * Read one word starting at `i`, with quotes and escapes resolved the way a shell does: single
   * quotes are literal, double quotes expand `$` and backticks, a backslash escapes one character.
   * Returns null on unterminated quotes.
   */
  const readWord = (): (Word & { quoted: boolean }) | null => {
    let value = "";
    let unsafe = false;
    let quoted = false;
    const startsWord = () => value === "" && !quoted;
    while (i < s.length && !WORD_END.has(s[i])) {
      const c = s[i];
      if (c === "'") {
        const close = s.indexOf("'", i + 1);
        if (close < 0) return null;
        value += s.slice(i + 1, close);
        quoted = true;
        i = close + 1;
      } else if (c === '"') {
        quoted = true;
        i++;
        for (;;) {
          if (i >= s.length) return null;
          const d = s[i];
          if (d === '"') break;
          if (d === "\\" && i + 1 < s.length && "$`\"\\\n".includes(s[i + 1])) {
            if (s[i + 1] !== "\n") value += s[i + 1];
            i += 2;
            continue;
          }
          if (d === "$") {
            const ref = reference(i);
            if (ref) {
              value += ref.value;
              i += ref.length;
              continue;
            }
          }
          if (d === "$" || d === "`") unsafe = true;
          value += d;
          i++;
        }
        i++;
      } else if (c === "\\") {
        if (i + 1 >= s.length) return null;
        if (s[i + 1] !== "\n") value += s[i + 1];
        quoted = true;
        i += 2;
      } else {
        if (c === "$") {
          // Unquoted, the value would be split on whitespace and globbed: only plain values are used.
          // Inside double quotes (above) any value is one word, so any value is fine there
          const ref = reference(i);
          if (ref && ref.value !== "" && !/[\s*?[{~]/.test(ref.value)) {
            value += ref.value;
            i += ref.length;
            continue;
          }
        }
        // A `~` that starts a word, alone or before a `/`, is the home directory. `~user` is not understood
        if (c === "~" && home && startsWord() && (i + 1 >= s.length || s[i + 1] === "/" || WORD_END.has(s[i + 1]))) {
          value += home;
          i++;
          continue;
        }
        if (c === "$" || c === "`" || c === "*" || c === "?" || c === "[" || c === "{" || (c === "~" && startsWord())) unsafe = true;
        value += c;
        i++;
      }
    }
    return { value, unsafe, quoted };
  };

  /** Skip spaces, tabs and escaped newlines (a line continuation is blank space between words). */
  const skipBlanks = () => {
    while (i < s.length && (s[i] === " " || s[i] === "\t" || (s[i] === "\\" && s[i + 1] === "\n"))) i += s[i] === "\\" ? 2 : 1;
  };

  /**
   * End the current segment at `i`. Fails (false) on an empty one before an operator (`&& b`). The
   * assignments of a segment of only assignments are remembered here, in source order, which is
   * execution order since `&` and compound commands are rejected (and those after a `||` are not kept).
   */
  const endSegment = (connector: "&&" | "||" | ";" | "", operator: boolean): boolean => {
    const empty = cur.words.length === 0 && cur.redirects.length === 0;
    if (empty && operator) return false;
    if (!empty) {
      const assigned = assignments(cur);
      if (assigned) {
        // A variable set where it may not run is unknown from then on, so `$VAR` after it is not expanded
        for (const [name, value] of assigned) {
          if (cur.conditional) vars.delete(name);
          else vars.set(name, value);
        }
        cur.assignment = true;
        cur.unsafe = false;
      }
      cur.end = i;
      cur.connector = connector;
      segments.push(cur);
    }
    return true;
  };

  /**
   * Read the bodies of the heredocs opened on the line that just ended, up to their delimiter lines.
   * An unquoted delimiter (`<<EOF`) expands `$`, backticks and backslashes in the body, so such a
   * body is not what the command gets and the heredoc is marked unsafe. `<<-` strips leading tabs.
   */
  const readHeredocBodies = (): boolean => {
    for (const h of pendingHeredocs) {
      h.seg.bodyStart ??= i;
      const lines: string[] = [];
      let found = false;
      while (i < s.length) {
        let nl = s.indexOf("\n", i);
        if (nl < 0) nl = s.length;
        let line = s.slice(i, nl);
        i = Math.min(nl + 1, s.length);
        if (h.stripTabs) line = line.replace(/^\t+/, "");
        if (line === h.delimiter) {
          found = true;
          break;
        }
        lines.push(line);
      }
      if (!found) return false;
      const body = lines.length ? lines.join("\n") + "\n" : "";
      h.seg.heredoc = { body, unsafe: !h.quoted && /[$`\\]/.test(body) };
      h.seg.sourceEnd = i;
    }
    pendingHeredocs.length = 0;
    return true;
  };

  while (i < s.length) {
    skipBlanks();
    if (i >= s.length) break;
    const c = s[i];
    if (cur.words.length === 0 && cur.redirects.length === 0) cur.start = i;

    if (c === "#" && cur.words.length === 0) {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (c === "\n") {
      if (!endSegment("", false)) return null;
      i++;
      if (!readHeredocBodies()) return null;
      conditional = false;
      cur = fresh(i);
    } else if (c === ";") {
      if (s[i + 1] === ";") return null;
      if (!endSegment(";", true)) return null;
      i++;
      conditional = false;
      cur = fresh(i);
    } else if (c === "&") {
      if (s[i + 1] !== "&") return null; // background job, or `&>`
      if (!endSegment("&&", true)) return null;
      i += 2;
      cur = fresh(i);
    } else if (c === "|") {
      if (s[i + 1] === "|") {
        // `a || b`: b runs only if a fails. It is its own command, and what follows it up to a `;` or
        // newline may not run either
        if (!endSegment("||", true)) return null;
        i += 2;
        conditional = true;
        cur = fresh(i);
      } else {
        cur.pipelined = true;
        i++;
      }
    } else if (c === "(" || c === ")") {
      return null;
    } else if (c === "<" || c === ">") {
      const fdWord = cur.words.at(-1);
      // `2>file`: a digit word right before the operator is the file descriptor. `echo 2 > f` is not:
      // there the digit is an argument, and it is not adjacent to the operator
      const fdAdjacent = fdWord && /^\d$/.test(fdWord.value) && s[i - 1] === fdWord.value && !fdWord.unsafe;
      const fd = fdAdjacent ? Number(fdWord.value) : c === ">" ? 1 : 0;
      if (fdAdjacent) cur.words.pop();
      if (s.startsWith("<<<", i)) {
        i += 3;
        skipBlanks();
        if (!readWord()) return null;
        cur.unsafe = true;
      } else if (s.startsWith("<<", i)) {
        i += 2;
        const stripTabs = s[i] === "-";
        if (stripTabs) i++;
        skipBlanks();
        const delimiter = readWord();
        if (!delimiter || delimiter.value === "") return null;
        pendingHeredocs.push({ seg: cur, delimiter: delimiter.value, quoted: delimiter.quoted, stripTabs });
        // `<<EOF cat`: the heredoc came before any word, so mark the segment as non-empty
        if (cur.redirects.length === 0 && cur.words.length === 0) cur.redirects.push({ fd: 0, op: "<", target: "", unsafe: false });
      } else {
        let op: Redirect["op"] = c;
        i++;
        if (c === ">" && s[i] === ">") {
          op = ">>";
          i++;
        } else if (s[i] === "&") {
          op = c === ">" ? ">&" : "<&";
          i++;
        }
        skipBlanks();
        const target = readWord();
        if (!target || target.value === "") return null;
        cur.redirects.push({ fd, op, target: target.value, unsafe: target.unsafe });
      }
    } else {
      const word = readWord();
      if (!word) return null;
      if (cur.words.length === 0) {
        if (!word.unsafe && COMPOUND.has(word.value)) return null;
        // `VAR=x cmd` changes what cmd does. Unless the segment turns out to be only assignments, see endSegment
        if (/^[A-Za-z_]\w*=/.test(word.value)) cur.unsafe = true;
      }
      cur.words.push({ value: word.value, unsafe: word.unsafe });
    }
  }

  if (pendingHeredocs.length > 0) return null;
  const last = cur.words.length > 0 || cur.redirects.length > 0;
  if (last) {
    cur.end = i;
    segments.push(cur);
  } else if (segments.at(-1)?.connector === "&&" || segments.at(-1)?.connector === "||") {
    return null; // trailing `&&` or `||`
  }
  return segments.length > 0 ? segments : null;
}

/**
 * The count and files of `head` and `tail`: `-n 5`, `-n5`, `-5`, `-n +5`. Any other option is not
 * understood (null), since it could change what is read (`-c` counts bytes, `-q` and `-v` change
 * the headers of several files). The count defaults to 10, as the commands do.
 */
function countArgs(args: string[]): { count: string; files: string[] } | null {
  let count = "10";
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-n") {
      if (i + 1 >= args.length) return null;
      count = args[++i];
    } else if (/^-n\+?\d+$/.test(a)) count = a.slice(2);
    else if (/^-\d+$/.test(a)) count = a.slice(1);
    else if (a.startsWith("-") && a !== "-") return null;
    else files.push(a);
  }
  return /^\+?\d+$/.test(count) ? { count, files } : null;
}

/**
 * Find the reads of each segment, tracking `cd` so relative paths resolve.
 *
 * A segment is `clean` when none of its words, redirects or heredoc is unsafe. Only a clean one is
 * ever classified: an unclean one is "ran", a command shown as written with no reads. A `cd` that
 * isn't understood makes the directory unknown, and so every relative path after it.
 */
function classifyAll(raw: RawSegment[], script: string, options: ParseOptions): Segment[] {
  // Directory the next command runs in, relative to the starting one. Null once unknown.
  let dir: string | null = "";

  /**
   * Resolve a path through `cd`, and show it relative to the working directory when inside it, as
   * written otherwise (absolute). Null when the directory is unknown.
   */
  const resolve = (p: string): string | null => {
    if (!posix.isAbsolute(p) && dir === null) return null;
    const full = posix.normalize(posix.isAbsolute(p) ? p : posix.join(dir ?? "", p));
    const cwd = options.cwd?.replace(/\/+$/, "");
    if (cwd && full.startsWith(cwd + "/")) return full.slice(cwd.length + 1);
    // Under the home directory, as `~/...`, which is how the stock read tool shows it
    const home = options.home?.replace(/\/+$/, "");
    if (home && (full === home || full.startsWith(home + "/"))) return "~" + full.slice(home.length);
    return full === "" ? "." : full.replace(/\/$/, "") || "/";
  };

  return raw.map((seg, index): Segment => {
    const text = script.slice(seg.start, seg.end).trim();
    // The heredoc body follows the line the heredoc starts on, which may hold other commands
    const source = seg.bodyStart !== undefined ? `${text}\n${script.slice(seg.bodyStart, seg.sourceEnd).trimEnd()}` : text;
    const done = (ops: Op[]): Segment => ({ source, connector: seg.connector, heredoc: seg.bodyStart !== undefined, ops });
    const ran = () => done([]);

    if (seg.assignment) return done([]);
    // May not run: not a read, and a `cd` here leaves the directory unknown
    if (seg.conditional) {
      if (seg.words[0]?.value === "cd") dir = null;
      return ran();
    }

    const words = seg.words;
    const name = words[0]?.value;
    const clean = !seg.unsafe && !seg.pipelined && words.every((w) => !w.unsafe) && seg.redirects.every((r) => !r.unsafe);

    if (name === "cd") {
      const target = words[1];
      if (clean && words.length === 2 && seg.redirects.length === 0 && !target.value.startsWith("-") && target.value !== "") {
        const next = posix.isAbsolute(target.value) ? target.value : dir === null ? null : posix.join(dir, target.value);
        dir = next === null ? null : posix.normalize(next);
        // `cd x || something`: if the cd fails the script goes on in the old directory, unless what
        // follows ends it (`|| exit 1`, the usual guard), so the directory is unknown from here
        if (seg.connector === "||" && raw[index + 1]?.words[0]?.value !== "exit") dir = null;
      } else dir = null;
      return done([]);
    }
    if (!clean || !name) return ran();

    const args = words.slice(1).map((w) => w.value);
    const flags = args.filter((a) => a.startsWith("-") && a.length > 1);
    const files = args.filter((a) => !(a.startsWith("-") && a.length > 1));

    // A command that redirects stdout (to a file, or `> /dev/null`) or reads a heredoc or stdin is not
    // the plain read it looks like: `cat a b > c` concatenates, it doesn't print the files. Stderr
    // redirects (`2>/dev/null`) and fd duplications (`2>&1`) don't change what is read.
    const stdoutFiles = seg.redirects.filter((r) => r.fd === 1 && (r.op === ">" || r.op === ">>") && r.target !== "/dev/null");
    const stdoutNull = seg.redirects.some((r) => r.fd === 1 && r.op === ">" && r.target === "/dev/null");
    const stdin = seg.redirects.some((r) => r.op === "<" && r.target !== "");
    const heredoc = seg.heredoc;
    const other = stdin || (heredoc?.unsafe ?? false);
    if (other) return ran();
    const plain = !heredoc && stdoutFiles.length === 0 && !stdoutNull;

    /** Paths resolved, or null if any is unknown (a read of an unknown path is not claimed). */
    const paths = (list: string[]): string[] | null => {
      const resolved = list.map(resolve);
      return resolved.every((p): p is string => p !== null) ? resolved : null;
    };
    const each = <T extends Op>(list: string[], make: (p: string) => T): Segment => {
      const resolved = paths(list);
      return resolved ? done(resolved.map(make)) : ran();
    };

    switch (name) {
      case "cat":
        // Flags are not understood: `-n` numbers the lines, so what is printed is not the file
        return flags.length === 0 && files.length > 0 && plain ? each(files, (path) => ({ kind: "read", path })) : ran();
      case "head":
      case "tail": {
        const parsed = plain ? countArgs(args) : null;
        if (!parsed || parsed.files.length !== 1) return ran();
        const n = parsed.count;
        // As the stock read tool writes the range of an offset and a limit (formatReadLineRange):
        // `start-end`, or `start` alone when there is only an offset. The last N lines of a tail have
        // no start line to give without reading the file, and the stock tool has no form for them:
        // they are `-N`, counted from the end
        const range = name === "head" ? `1-${n}` : n.startsWith("+") ? n.slice(1) : `-${n}`;
        return each(parsed.files, (path) => ({ kind: "read", path, range }));
      }
      case "sed": {
        // `sed -n 'A,Bp' f`. Anything else, `sed -i` included, is not a read
        const m = plain && args.length === 3 && args[0] === "-n" ? /^(\d+)(?:,(\d+|\$))?p$/.exec(args[1]) : null;
        if (!m) return ran();
        const range = m[2] === undefined ? `${m[1]}-${m[1]}` : m[2] === "$" ? m[1] : `${m[1]}-${m[2]}`;
        return each([args[2]], (path) => ({ kind: "read", path, range }));
      }
      default:
        return ran();
    }
  });
}

/** The commands of a bash script and the files they read. A script that isn't understood is one command. */
export function parseScript(script: string, options: ParseOptions = {}): Parsed {
  const raw = scan(script, options.home);
  if (!raw) return { commands: [{ text: script.trim(), connector: "" }], reads: [] };
  const segments = classifyAll(raw, script, options);
  const seen = new Set<string>();
  const reads: Read[] = [];
  for (const op of segments.flatMap((segment) => segment.ops)) {
    const key = `${op.path}\0${op.range ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reads.push({ path: op.path, ...(op.range ? { range: op.range } : {}) });
  }
  // `cmd || fallback` is one command in the display: `||` is a guard on the command before it (`|| true`,
  // `|| exit 1`, `|| echo failed`), not a step of its own. The fallback is already known to claim no
  // reads. A command with a heredoc is not merged, its source spans lines and `||` follows the first
  const commands: Command[] = [];
  let joined = false; // the last command ended in `||`
  for (const [index, segment] of segments.entries()) {
    const previous = commands.at(-1);
    if (joined && previous && !segments[index - 1].heredoc) {
      previous.text += ` || ${segment.source}`;
      previous.connector = segment.connector as Command["connector"];
    } else commands.push({ text: segment.source, connector: segment.connector as Command["connector"] });
    joined = segment.connector === "||";
  }
  return { commands, reads };
}
