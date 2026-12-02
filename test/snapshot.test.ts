/** Run: npm test */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Snapshotter } from "../extensions/bash-diff/snapshot.ts";

const makeDiff = (before: string, after: string) =>
  [...before.split("\n").filter(Boolean).map((l) => `-${l}`), ...after.split("\n").filter(Boolean).map((l) => `+${l}`)].join("\n");

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const write = (path: string, content: string | Buffer) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bash-diff-test-"));
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  write(".gitignore", "ignored.log\n");
  write("a.txt", "one\ntwo\n");
  write("gone.txt", "bye\n");
  write("bin.dat", Buffer.from([0, 1, 2, 3]));
  git("add", ".");
  git("commit", "-qm", "init");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Snapshot, run `change`, snapshot, diff. */
async function changes(change: () => void) {
  const snap = (await Snapshotter.open(dir))!;
  assert.ok(snap);
  const before = (await snap.take())!;
  change();
  const after = (await snap.take())!;
  const result = await snap.diff(before, after, makeDiff);
  await snap.close();
  return result!;
}

test("modified, added (untracked) and deleted files", async () => {
  const { files } = await changes(() => {
    write("a.txt", "one\n2\n");
    write("src/new.ts", "export {};\n");
    rmSync(join(dir, "gone.txt"));
  });
  assert.equal(files.find((f) => f.path === "gone.txt")!.diff, undefined); // no content for a deleted file
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.added, f.removed]),
    [
      ["a.txt", "modified", 2, 2],
      ["gone.txt", "deleted", 0, 0],
      ["src/new.ts", "added", 1, 0],
    ],
  );
});

test("no changes", async () => {
  const result = await changes(() => {});
  assert.deepEqual(result.files, []);
});

test("ignored files are not seen", async () => {
  const { files } = await changes(() => write("ignored.log", "noise\n"));
  assert.deepEqual(files, []);
});

test("changes already there before the command are not attributed to it", async () => {
  write("a.txt", "dirty before\n"); // uncommitted, before the first snapshot
  const { files } = await changes(() => write("b.txt", "new\n"));
  assert.deepEqual(files.map((f) => f.path), ["b.txt"]);
});

test("binary files and mode changes are listed with a note", async () => {
  const { files } = await changes(() => {
    write("bin.dat", Buffer.from([9, 0, 9]));
    chmodSync(join(dir, "a.txt"), 0o755);
  });
  assert.deepEqual(files.map((f) => [f.path, f.note, f.diff]), [
    ["a.txt", "mode 100644 to 100755", undefined],
    ["bin.dat", "binary", undefined],
  ]);
});

test("files over the size limit are listed without a diff", async () => {
  const { files } = await changes(() => write("big.txt", "x".repeat(1_100_000)));
  assert.deepEqual(files.map((f) => [f.path, f.note]), [["big.txt", "too large"]]);
});

test("a command run in a subdirectory still sees the whole project", async () => {
  mkdirSync(join(dir, "sub"));
  const snap = (await Snapshotter.open(join(dir, "sub")))!;
  assert.equal(snap.root.endsWith(dir.split("/").pop()!), true);
  const before = (await snap.take())!;
  write("a.txt", "changed\n");
  const result = await snap.diff(before, (await snap.take())!, makeDiff);
  await snap.close();
  assert.deepEqual(result!.files.map((f) => f.path), ["a.txt"]);
});

test("the repository is left untouched", async () => {
  const state = () => ({
    index: execFileSync("shasum", [join(dir, ".git/index")], { encoding: "utf8" }),
    refs: git("for-each-ref"),
    objects: readdirSync(join(dir, ".git/objects")).sort(),
    staged: git("diff", "--cached", "--name-only"),
  });
  write("untracked.txt", "x\n"); // must stay untracked, not staged by the snapshot
  const first = state();
  await changes(() => write("a.txt", "changed\n"));
  assert.deepEqual(state(), first);
  assert.match(git("status", "--porcelain"), /\?\? untracked.txt/);
});

test("not a repository", async () => {
  const plain = mkdtempSync(join(tmpdir(), "bash-diff-plain-"));
  assert.equal(await Snapshotter.open(plain), null);
  rmSync(plain, { recursive: true });
});

test("a renamed file is a move, with a diff only if its content changed too", async () => {
  write("big.txt", "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n");
  git("add", "big.txt");
  git("commit", "-qm", "big");
  const { files } = await changes(() => {
    git("mv", "gone.txt", "moved.txt"); // same content
    git("mv", "big.txt", "renamed.txt");
    write("renamed.txt", "line 1\nline 2\nline 3\nline 4\nline 5\nline six\n"); // and a little edit
  });
  assert.deepEqual(
    files.map((f) => [f.from, f.path, f.status, f.diff === undefined ? "no diff" : "diff"]),
    [
      ["gone.txt", "moved.txt", "moved", "no diff"],
      ["big.txt", "renamed.txt", "moved", "diff"],
    ],
  );
});

/** Commit these files, so a test can delete them. */
function commit(paths: Record<string, string>) {
  for (const [path, content] of Object.entries(paths)) write(path, content);
  git("add", ".");
  git("commit", "-qm", "more");
}

test("a folder deleted whole is one entry, with how many files it held", async () => {
  commit({ "docs/a.md": "a\n", "docs/b.md": "b\n", "docs/sub/c.md": "c\n", "src/x.ts": "x\n", "src/y.ts": "y\n" });
  const { files, omitted } = await changes(() => {
    rmSync(join(dir, "docs"), { recursive: true });
    rmSync(join(dir, "src/x.ts")); // only part of src
    rmSync(join(dir, "gone.txt"));
  });
  assert.equal(omitted, 0);
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.files]),
    [
      ["docs", "deleted", 3],
      ["gone.txt", "deleted", undefined],
      ["src/x.ts", "deleted", undefined],
    ],
  );
});

test("a folder is not whole when files were moved out, or something remains in it", async () => {
  commit({ "moved/a.md": "a content\n", "moved/b.md": "b\n", "kept/a.md": "a\n", "kept/b.md": "b\n", "lone/z.md": "z\n" });
  const { files } = await changes(() => {
    rmSync(join(dir, "kept/a.md"));
    rmSync(join(dir, "kept/b.md"));
    write("kept/ignored.log", "still here\n"); // the folder is still on disk
    rmSync(join(dir, "moved/b.md"));
    write("elsewhere/a.md", "a content\n"); // a.md moved out, b.md deleted
    rmSync(join(dir, "moved/a.md"));
    rmSync(join(dir, "lone"), { recursive: true }); // one file: named, not its folder
  });
  assert.ok(files.every((f) => f.files === undefined), JSON.stringify(files));
  assert.ok(files.some((f) => f.path === "lone/z.md" && f.status === "deleted"));
});

test("a deleted folder of many files is not cut to the listing limit", async () => {
  commit(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`big/f${i}.txt`, `${i}\n`])));
  const { files, omitted } = await changes(() => rmSync(join(dir, "big"), { recursive: true }));
  assert.deepEqual(files.map((f) => [f.path, f.files]), [["big", 150]]);
  assert.equal(omitted, 0);
});

test("a deleted file is listed by name: no blob is read, so no line count and no note for a binary one", async () => {
  const { files } = await changes(() => {
    rmSync(join(dir, "gone.txt"));
    rmSync(join(dir, "bin.dat"));
  });
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.added, f.removed, f.note, f.diff]),
    [
      ["bin.dat", "deleted", 0, 0, undefined, undefined],
      ["gone.txt", "deleted", 0, 0, undefined, undefined],
    ],
  );
});
