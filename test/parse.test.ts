/** Run: npm test */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseScript } from "../extensions/bash-diff/parse.ts";
import { readsBlock } from "../extensions/bash-diff/render.ts";

const texts = (script: string) => parseScript(script).commands.map((c) => c.text);
const paths = (script: string, cwd?: string) => parseScript(script, { cwd }).reads.map((r) => (r.range ? `${r.path} (${r.range})` : r.path));

test("cat reads each file", () => {
  assert.deepEqual(paths("cat a.md b.md"), ["a.md", "b.md"]);
  assert.deepEqual(paths("cat -n a.md"), []); // options change the output
  assert.deepEqual(paths("cat a b > c"), []); // concatenation into a file
  assert.deepEqual(paths("cat a 2>/dev/null"), ["a"]);
});

test("head, tail and sed -n read a range", () => {
  assert.deepEqual(paths("head -n 20 f"), ["f (1-20)"]);
  assert.deepEqual(paths("head -5 f"), ["f (1-5)"]);
  assert.deepEqual(paths("head f"), ["f (1-10)"]);
  assert.deepEqual(paths("tail -n 30 f"), ["f (-30)"]);
  assert.deepEqual(paths("tail -n +30 f"), ["f (30)"]);
  assert.deepEqual(paths("sed -n '10,20p' f"), ["f (10-20)"]);
  assert.deepEqual(paths("sed -n '7p' f"), ["f (7-7)"]);
  assert.deepEqual(paths("sed -n '5,$p' f"), ["f (5)"]);
});

test("writes, edits and other commands are not reads", () => {
  assert.deepEqual(paths("sed -i 's/a/b/' f"), []);
  assert.deepEqual(paths("sed 's/a/b/' f"), []);
  assert.deepEqual(paths("git status && npm test"), []);
  assert.deepEqual(paths("cat a | grep x"), []); // a pipeline is never split
  assert.deepEqual(paths("cat > f <<EOF\nx\nEOF"), []);
  assert.deepEqual(paths("python3 - <<'EOF'\nprint(open('a').read())\nEOF"), []);
});

test("reads are found in a script with other commands, in order, without repeats", () => {
  assert.deepEqual(paths("cat a.md && git status; head -n 3 b.md\ncat a.md"), ["a.md", "b.md (1-3)"]);
});

test("cd prefixes the paths that follow, and paths inside cwd are relative", () => {
  assert.deepEqual(paths("cd src && cat a.ts"), ["src/a.ts"]);
  assert.deepEqual(paths("cat /work/proj/a.ts", "/work/proj"), ["a.ts"]);
  assert.deepEqual(paths("cat /elsewhere/a.ts", "/work/proj"), ["/elsewhere/a.ts"]);
  assert.deepEqual(paths("cd $DIR && cat a.ts"), []); // unknown directory
});

test("variables set earlier in the script are expanded", () => {
  assert.deepEqual(paths('REPO=/work/other && cd "$REPO" && cat README.md'), ["/work/other/README.md"]);
  assert.deepEqual(paths("D=src; cat $D/a.ts ${D}/b.ts"), ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(paths('export F=notes.md\ncat "$F"'), ["notes.md"]);
  assert.deepEqual(paths('A=x; B="$A/y"; cat $B'), ["x/y"]);
});

test("variables that can't be expanded safely stay unclaimed", () => {
  assert.deepEqual(paths("cat $UNSET"), []);
  assert.deepEqual(paths("F=`date` && cat $F"), []); // command substitution
  assert.deepEqual(paths("F=$(date) && cat $F"), []); // a subshell, not followed
  assert.deepEqual(paths('F="a b" && cat $F'), []); // would be split on the space
  assert.deepEqual(paths('F="a b" && cat "$F"'), ["a b"]); // quoted: one word
  assert.deepEqual(paths("F=~/x && cat $F"), []); // tilde expansion
  assert.deepEqual(paths("F=a cat b"), []); // a prefix assignment applies to that command only
  assert.deepEqual(paths("F=1 && cat '$F'"), ["$F"]); // single quotes: literal
});

test("scripts with structure the parser doesn't follow have no reads", () => {
  for (const script of ["cat a &", "if true; then cat a; fi", "for f in a b; do cat $f; done", "(cat a)", "cat a &&", "cat 'a", "cat <<EOF\nno end", ""]) {
    assert.deepEqual(parseScript(script).reads, [], script);
  }
});

test("read lines", () => {
  const style = { dim: (t: string) => t, command: (t: string) => t, verb: (t: string) => t, output: (t: string) => t };
  assert.deepEqual(readsBlock([{ path: "a.md" }, { path: "b.ts", range: "1-3" }], style, { isOpen: () => false })?.lines, ["● read a.md, b.ts:1-3"]);
});

test("the script is split into its commands, a heredoc stays with its command", () => {
  const script = "cat > SPRING.md << 'EOF'\n# Spring\nbody\nEOF\ncat SPRING.md";
  assert.deepEqual(texts(script), ["cat > SPRING.md << 'EOF'\n# Spring\nbody\nEOF", "cat SPRING.md"]);
  assert.deepEqual(parseScript(script).reads, [{ path: "SPRING.md" }]);
  assert.deepEqual(texts("cd src && cat a.ts; git status | head\nls"), ["cd src", "cat a.ts", "git status | head", "ls"]);
  assert.deepEqual(texts("cat a <<EOF && cat b\nx\nEOF"), ["cat a <<EOF\nx\nEOF", "cat b"]);
});

test("a script that isn't understood is one command", () => {
  assert.deepEqual(texts("for f in a b; do\n  cat $f\ndone"), ["for f in a b; do\n  cat $f\ndone"]);
  assert.deepEqual(texts("a & b"), ["a & b"]);
});

test("each command knows what joins it to the next", () => {
  const joins = (script: string) => parseScript(script).commands.map((c) => c.connector);
  assert.deepEqual(joins("a && b; c\nd"), ["&&", ";", "", ""]);
  assert.deepEqual(joins("cat a <<EOF && cat b\nx\nEOF"), ["&&", ""]);
  assert.deepEqual(joins("a || b && c; d"), ["&&", ";", ""]);
});

test("a `||` fallback stays with its command, and what only runs when the one before fails claims no reads", () => {
  // The fallback is part of the command it guards, not a step of its own
  assert.deepEqual(texts("ls f 2>&1 || true"), ["ls f 2>&1 || true"]);
  assert.deepEqual(texts("a || b || c && d; e"), ["a || b || c", "d", "e"]);
  assert.deepEqual(parseScript("a || b || c && d; e").commands.map((c) => c.connector), ["&&", ";", ""]);
  assert.deepEqual(parseScript("cat a || cat b").reads, [{ path: "a" }]);
  // The conditional part ends at the `;` or newline
  assert.deepEqual(parseScript("cat a || cat b && cat c; cat d\ncat e").reads.map((r) => r.path), ["a", "d", "e"]);
  // A `cd` or variable that may not have happened is unknown afterwards
  assert.deepEqual(paths("cat a || cd x; cat b"), ["a"]);
  assert.deepEqual(paths("F=1 || F=2; cat $F"), []);
  // A `cd` that may fail leaves the directory unknown, unless the script ends when it does
  assert.deepEqual(paths("cd x || true; cat f"), []);
  assert.deepEqual(paths("cd x || cd y; cat f"), []);
  assert.deepEqual(paths("cd x || exit 1; cat f"), ["x/f"]);
  assert.deepEqual(paths("cd x && cat f || true"), ["x/f"]);
  assert.deepEqual(parseScript("cat a ||").commands.length, 1); // dangling: not understood
});

test("a script with heredocs, reads, an edit and a `||` is split into every command", () => {
  const script = [
    "cat > .t.md << 'EOF'",
    "line one",
    "EOF",
    "echo '--- read ---'; cat .t.md",
    "sed -i '' 's/one/1/' .t.md",
    "echo '--- after ---'; cat .t.md",
    "rm .t.md",
    "ls .t.md 2>&1 || true",
  ].join("\n");
  assert.deepEqual(texts(script), [
    "cat > .t.md << 'EOF'\nline one\nEOF",
    "echo '--- read ---'",
    "cat .t.md",
    "sed -i '' 's/one/1/' .t.md",
    "echo '--- after ---'",
    "cat .t.md",
    "rm .t.md",
    "ls .t.md 2>&1 || true",
  ]);
  assert.deepEqual(parseScript(script).reads, [{ path: ".t.md" }]);
});

test("a leading ~ and $HOME are the home directory when it is known, and paths under it are shown as ~/", () => {
  const home = "/home/me";
  const at = (script: string, cwd = "/work") => parseScript(script, { cwd, home }).reads.map((r) => (r.range ? `${r.path} (${r.range})` : r.path));
  // The case that was missed: a ranged read of a file under the home directory
  assert.deepEqual(at("sed -n '1,80p' ~/.pi/agent/extensions/bash-diff/index.ts"), ["~/.pi/agent/extensions/bash-diff/index.ts (1-80)"]);
  assert.deepEqual(at("cat ~/a.md"), ["~/a.md"]);
  assert.deepEqual(at("cat $HOME/a.md ${HOME}/b.md \"$HOME/c.md\""), ["~/a.md", "~/b.md", "~/c.md"]);
  assert.deepEqual(at("head -n 5 ~/notes/todo.txt"), ["~/notes/todo.txt (1-5)"]);
  // Inside the working directory it is relative, as before, even when written with ~
  assert.deepEqual(at("cat ~/work/a.md", "/home/me/work"), ["a.md"]);
  // Outside both: absolute
  assert.deepEqual(at("cat /etc/hosts"), ["/etc/hosts"]);
  // A cd to the home directory moves the relative paths that follow
  assert.deepEqual(at("cd ~/proj && cat a.md"), ["~/proj/a.md"]);
  assert.deepEqual(at("cd ~ && cat a.md"), ["~/a.md"]);
  // Not understood, so not claimed: someone else's home, an assignment
  for (const script of ["cat ~root/a", "F=~/a && cat $F", "cat ~x/y"]) assert.deepEqual(at(script), [], script);
  // A tilde that doesn't start a word, or is quoted, is a character of a relative path, as the shell takes it
  assert.deepEqual(at("cat a~/b '~/c'"), ["a~/b", "~/c"]);
  // The script's own HOME wins over the real one
  assert.deepEqual(at("HOME=/tmp/h && cat $HOME/a"), ["/tmp/h/a"]);
  // Without the home directory, none of it is understood
  assert.deepEqual(parseScript("cat ~/a.md $HOME/b.md", { cwd: "/work" }).reads, []);
});
