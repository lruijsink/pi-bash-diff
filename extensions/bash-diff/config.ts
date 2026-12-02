/**
 * config: the options of the extension, from JSON files.
 *
 * Pi has no options API for extensions. Its convention (docs: configuration.md, extensions.md) is a
 * file in the agent directory for the user's settings, `<agent dir>/bash-diff.json`, and one in the
 * project's `.pi` directory, which is only read when the project is trusted. The project file wins.
 * Each file holds only the options it changes. Every option is optional.
 *
 * A file that is missing is fine. One that can't be read, isn't JSON, or holds a wrong value
 * is ignored for that option and reported, never an error: the extension must keep working.
 *
 * No Pi imports, the paths are given by the caller, so this runs under plain node for tests.
 */
import { readFileSync } from "node:fs";

export interface Config {
  /**
   * The most rows the collapsed script takes, at least 2. A longer script is cut to that many rows
   * (one fewer if that would leave out one line only), the last with `N more lines` at its right
   * edge. A command with more lines than the rows left is joined into one row (`a ⏎ b ⏎ c`).
   */
  commandPreviewLines: number;
  /**
   * The most rows a collapsed diff (an edit or a new file) takes, at least 2. A longer diff is cut to
   * its changed lines, that many (or one fewer), the last with the notice.
   */
  editPreviewLines: number;
  /** The most rows the collapsed output takes, at least 2. Longer output is cut to that many lines, the last with the notice. */
  outputPreviewLines: number;
}

export const DEFAULT_CONFIG: Config = { commandPreviewLines: 3, editPreviewLines: 5, outputPreviewLines: 3 };

/** The options and what each takes, for checking the files: a whole number of lines. */
const OPTIONS = Object.keys(DEFAULT_CONFIG) as Array<keyof Config>;

const isLineCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** The fewest rows an option can have: a cut item keeps at least one row, the one with the notice, and the notice must hide two lines. */
const MINIMUM: Record<keyof Config, number> = { commandPreviewLines: 2, editPreviewLines: 2, outputPreviewLines: 2 };

/**
 * The options in one file's text. Unknown keys and wrong values are left out and described in
 * `problems`, so a typo is noticed instead of silently ignored.
 */
export function parseConfig(text: string, source: string): { options: Partial<Config>; problems: string[] } {
  const problems: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { options: {}, problems: [`${source}: not valid JSON (${(error as Error).message})`] };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { options: {}, problems: [`${source}: expected an object`] };
  }
  const options: Partial<Config> = {};
  for (const [key, value] of Object.entries(json)) {
    if (!(OPTIONS as string[]).includes(key)) problems.push(`${source}: unknown option "${key}"`);
    else if (!isLineCount(value) || value < MINIMUM[key as keyof Config]) {
      problems.push(`${source}: "${key}" must be a whole number of lines, ${MINIMUM[key as keyof Config]} or more`);
    }
    else options[key as keyof Config] = value;
  }
  return { options, problems };
}

/**
 * The options in effect: the defaults, then each file in turn, so a later file overrides an earlier
 * one for the options it sets. A file that doesn't exist is skipped without a word.
 */
export function loadConfig(files: string[]): { config: Config; problems: string[] } {
  const config = { ...DEFAULT_CONFIG };
  const problems: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") problems.push(`${file}: ${(error as Error).message}`);
      continue;
    }
    const parsed = parseConfig(text, file);
    Object.assign(config, parsed.options);
    problems.push(...parsed.problems);
  }
  return { config, problems };
}
