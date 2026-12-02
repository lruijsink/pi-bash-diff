/**
 * snapshot: what a command changed in the project, as git sees it.
 *
 * The working tree is hashed into a git tree object before and after the command, and the two
 * trees are diffed. Nothing is parsed, so it works for any command.
 *
 * The repository is left alone. The snapshots use a copy of the index (so only files that
 * changed are hashed) and write their objects to a temporary directory, with the repository's
 * objects as an alternate to read from. No ref, index, object or working tree file is touched.
 *
 * Why trees, and not `git diff` or `git stash create`: a tree names the working tree as it is,
 * including untracked files, and is made without staging anything or touching a ref. Two trees can
 * be diffed against each other, so changes that were already there before the command (uncommitted
 * edits) are in both and don't count as the command's.
 *
 * Everything here is best effort and returns null instead of throwing: a snapshot that fails must
 * never fail the command it is wrapped around.
 *
 * Pure of Pi: the diff format is injected, so this runs under plain node for tests.
 */
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Any git command taking longer than this is given up on. A snapshot of a huge working tree (the
 * first one hashes every untracked file) would otherwise hold up every bash call.
 */
const GIT_TIMEOUT_MS = 5000;
/** Files over this size on either side are listed without a diff: diffing them would stall the UI. */
const MAX_BLOB_BYTES = 1_000_000;
/** More changed files than this are counted, not listed. */
const MAX_FILES = 100;
/** Diffs beyond this many characters in total are listed without the diff: they are stored in the session. */
const MAX_STORED_DIFF_CHARS = 400_000;
/** Blobs are read this many at a time. */
const CONCURRENCY = 8;

export interface FileChange {
  /** Relative to the repository root. For a moved file, where it is now. */
  path: string;
  /** For a moved file, where it was. */
  from?: string;
  status: "added" | "modified" | "deleted" | "moved";
  added: number;
  removed: number;
  /**
   * Set for a deleted folder: how many files it held. Its `path` is the folder, and it has no line
   * counts or diff, since the files were not read.
   */
  files?: number;
  /** The diff as the edit tool shows it. Absent for deleted files, and for files with a `note`. */
  diff?: string;
  /** Why there is no diff: "binary", "too large", "submodule", "diff not stored" or a mode change. */
  note?: string;
}

export interface Changes {
  /** The repository root, which `FileChange.path` is relative to. */
  root: string;
  files: FileChange[];
  /** Changed files beyond the ones listed. */
  omitted: number;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

/** One line of `git diff-tree --raw`: what happened to one path. */
interface Entry {
  path: string;
  from?: string;
  oldMode: string;
  newMode: string;
  oldSha: string;
  newSha: string;
  status: string;
}

/** Turns two versions of a text into the display diff. Empty text means the file didn't exist. */
export type MakeDiff = (before: string, after: string) => string;

/**
 * Run git. Output is a Buffer, not a string: blobs are arbitrary bytes. `maxBuffer` makes an output
 * over it fail, which is how a blob over the size limit is noticed without reading all of it.
 */
function git(args: string[], cwd: string, env: NodeJS.ProcessEnv, maxBuffer = 256 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env, encoding: "buffer", maxBuffer, timeout: GIT_TIMEOUT_MS }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

/** A hash of all zeros is how git names the absent side of an added or deleted file. */
const isNull = (sha: string) => /^0+$/.test(sha);

export class Snapshotter {
  // Plain fields: node's type stripping (used by the tests) doesn't support constructor parameter properties
  readonly root: string;
  private readonly scratch: string;
  private readonly env: NodeJS.ProcessEnv;

  private constructor(root: string, scratch: string, env: NodeJS.ProcessEnv) {
    this.root = root;
    this.scratch = scratch;
    this.env = env;
  }

  /**
   * A snapshotter for the repository containing `cwd`, or null if there is none or git fails. It
   * owns a temporary directory (see `close`).
   */
  static async open(cwd: string): Promise<Snapshotter | null> {
    let scratch: string | undefined;
    try {
      // `--path-format=absolute` needs git 2.31. `--git-path` finds the right place in a linked
      // worktree, where the index and the objects are not under `cwd/.git`
      const [root, index, objects] = (
        await git(
          ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-path", "index", "--git-path", "objects"],
          cwd,
          process.env,
        )
      )
        .toString()
        .trim()
        .split("\n");
      scratch = await mkdtemp(join(tmpdir(), "bash-diff-"));
      await mkdir(join(scratch, "objects"));
      // A copy of the real index, for its stat cache: without it every file would be hashed on the
      // first snapshot. A new repository has no index yet, which is fine: it starts empty
      await copyFile(index, join(scratch, "index")).catch(() => {});
      const env = {
        ...process.env,
        // The snapshots write to the copy, never to the real index
        GIT_INDEX_FILE: join(scratch, "index"),
        // New objects (the blobs of changed files) go to the temp dir, the repository's are read
        // as an alternate, so `.git/objects` is not written to
        GIT_OBJECT_DIRECTORY: join(scratch, "objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
        // Don't refresh the real index or take its lock, which would get in the way of the user's own git
        GIT_OPTIONAL_LOCKS: "0",
      };
      return new Snapshotter(root, scratch, env);
    } catch {
      if (scratch) await rm(scratch, { recursive: true, force: true });
      return null; // not a repository, git is missing or too old
    }
  }

  private run(args: string[], maxBuffer?: number) {
    return git(args, this.root, this.env, maxBuffer);
  }

  /**
   * The tree hash of the working tree now (ignored files left out), or null if it can't be taken in
   * time. Run from the repository root, `add -A` covers the whole tree, not just `cwd`.
   */
  async take(): Promise<string | null> {
    try {
      // `core.fsmonitor=false`: don't let git start a file-system monitor daemon for a temp index
      await this.run(["-c", "core.fsmonitor=false", "add", "-A"]);
      return (await this.run(["write-tree"])).toString().trim();
    } catch {
      return null;
    }
  }

  /** The content of a blob, null when it is over the size limit (or can't be read). */
  private async blob(sha: string): Promise<Buffer | null> {
    if (isNull(sha)) return Buffer.alloc(0);
    try {
      return await this.run(["cat-file", "blob", sha], MAX_BLOB_BYTES + 1);
    } catch {
      return null;
    }
  }

  /**
   * What changed between two snapshots, or null if git fails.
   *
   * `-r` recurses into directories, `-M` finds renames (a move is one line, not a delete and a
   * create), `--no-abbrev` gives the whole blob hashes that `cat-file` needs, `-z` separates with
   * NUL so that paths with spaces or newlines survive.
   */
  async diff(before: string, after: string, makeDiff: MakeDiff): Promise<Changes | null> {
    let raw: string[];
    try {
      raw = (await this.run(["diff-tree", "-r", "-M", "--no-abbrev", "--raw", "-z", before, after]))
        .toString("utf8")
        .split("\0");
    } catch {
      return null;
    }

    // With -z: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" per file, and for a
    // rename (status R and a similarity, e.g. R100) "<old path>\0<new path>\0"
    const entries: Entry[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (!raw[i].startsWith(":")) continue;
      const [oldMode, newMode, oldSha, newSha, status] = raw[i].slice(1).split(" ");
      const from = status.startsWith("R") ? raw[++i] : undefined;
      entries.push({ path: raw[++i], from, oldMode, newMode, oldSha, newSha, status });
    }

    // A folder that is gone is one entry, not a line for each of its files. Before the cap below, so
    // that a deleted folder of hundreds of files is not cut to its first hundred
    const folders = await this.deletedFolders(before, entries);
    const items: Array<Entry | FileChange> = [];
    const placed = new Set<string>();
    for (const entry of entries) {
      const folder = entry.status === "D" ? folders.find((f) => entry.path.startsWith(f.path + "/")) : undefined;
      if (!folder) items.push(entry);
      else if (!placed.has(folder.path)) {
        placed.add(folder.path);
        items.push(folder);
      }
    }

    // Only the first files are read and diffed, the rest are counted. A branch switch or an
    // `npm install` can change thousands
    const listed = items.slice(0, MAX_FILES);
    const files: FileChange[] = [];
    for (let i = 0; i < listed.length; i += CONCURRENCY) {
      files.push(
        ...(await Promise.all(listed.slice(i, i + CONCURRENCY).map((item) => ("oldSha" in item ? this.change(item, makeDiff) : item)))),
      );
    }

    // Keep the stored diffs within the limit, the earliest files first. The counts stay, so the file
    // is still listed with how much changed
    let stored = 0;
    for (const file of files) {
      if (!file.diff) continue;
      stored += file.diff.length;
      if (stored > MAX_STORED_DIFF_CHARS) {
        delete file.diff;
        file.note = "diff not stored";
      }
    }
    return { root: this.root, files, omitted: items.length - listed.length };
  }

  /**
   * The folders that were deleted whole: every file the folder held before is among the deleted
   * ones, and the folder is gone from disk (so a folder that still holds ignored files, or an empty
   * directory, is not one). Only the top one of nested folders is returned, and only a folder of at
   * least two files: a lone file is better named than its folder.
   *
   * It costs a listing of the whole `before` tree, so it is only made when two or more files were
   * deleted. Best effort: no folders on any failure.
   */
  private async deletedFolders(before: string, entries: Entry[]): Promise<FileChange[]> {
    const deleted = entries.filter((entry) => entry.status === "D" && entry.oldMode !== "160000");
    if (deleted.length < 2) return [];

    // The folders that contain a deleted file, and how many deleted files each has
    const gone = new Map<string, number>();
    for (const { path } of deleted) {
      for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
        const folder = path.slice(0, at);
        gone.set(folder, (gone.get(folder) ?? 0) + 1);
      }
    }
    if (gone.size === 0) return [];

    try {
      // How many files each of those folders held before
      const held = new Map<string, number>();
      for (const path of (await this.run(["ls-tree", "-r", "--name-only", "-z", before])).toString("utf8").split("\0")) {
        for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
          const folder = path.slice(0, at);
          if (gone.has(folder)) held.set(folder, (held.get(folder) ?? 0) + 1);
        }
      }

      // Shortest first, so that a folder inside one already taken is skipped
      const whole: FileChange[] = [];
      for (const [folder, count] of [...gone].sort((a, b) => a[0].length - b[0].length)) {
        if (count < 2 || held.get(folder) !== count) continue;
        if (whole.some((taken) => folder.startsWith(taken.path + "/"))) continue;
        if (await exists(join(this.root, folder))) continue;
        whole.push({ path: folder, status: "deleted", added: 0, removed: 0, files: count });
      }
      return whole;
    } catch {
      return [];
    }
  }

  /**
   * One file's change. The checks are in order of cost: whatever can be told from the entry alone
   * (submodule, mode, plain rename) is decided before any blob is read.
   */
  private async change(entry: Entry, makeDiff: MakeDiff): Promise<FileChange> {
    const status = entry.status === "A" ? "added" : entry.status === "D" ? "deleted" : entry.from !== undefined ? "moved" : "modified";
    const file: FileChange = { path: entry.path, status, added: 0, removed: 0, ...(entry.from !== undefined ? { from: entry.from } : {}) };

    // Mode 160000 is a submodule: its "content" is a commit hash, not a file to diff
    if (entry.oldMode === "160000" || entry.newMode === "160000") return { ...file, note: "submodule" };
    if (entry.oldSha === entry.newSha) {
      // The same content: a move alone is not a change to describe, a mode change is
      if (status === "moved" && entry.oldMode === entry.newMode) return file;
      return { ...file, note: `mode ${entry.oldMode} to ${entry.newMode}` };
    }

    // A deleted file is listed by name: its content is gone, and as a diff it would only be noise. So
    // no blob is read for it, which also spares the cost of counting lines nobody shows
    if (status === "deleted") return file;

    const [before, after] = await Promise.all([this.blob(entry.oldSha), this.blob(entry.newSha)]);
    if (before === null || after === null) return { ...file, note: "too large" };
    // Git's own test for binary content: a NUL byte in the first 8000 bytes
    if (before.subarray(0, 8000).includes(0) || after.subarray(0, 8000).includes(0)) return { ...file, note: "binary" };

    const diff = makeDiff(before.toString("utf8"), after.toString("utf8"));
    const lines = diff.split("\n");
    return {
      ...file,
      added: lines.filter((line) => line.startsWith("+")).length,
      removed: lines.filter((line) => line.startsWith("-")).length,
      diff,
    };
  }

  /** Remove the temporary directory. Always call it, the snapshots keep objects there. */
  async close(): Promise<void> {
    await rm(this.scratch, { recursive: true, force: true });
  }
}
