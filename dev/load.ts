/**
 * Check that Pi's own loader accepts the extension: `node dev/load.ts`.
 *
 * Pi loads extensions with jiti, which compiles TypeScript with Babel. Node's own type stripping, which
 * the unit tests and dev/render.ts use, is more lenient: it drops type-only imports without looking at
 * them, so a type imported under the name of a class (a "Duplicate declaration") passes in node and
 * fails when Pi loads the extension. jiti's `transform` alone does not find that either: it shows
 * only when the file is imported. So this imports every source file the way Pi does, and reports the
 * ones it rejects. A file that can't be loaded for another reason (a package it needs is missing) is
 * reported apart, since that says nothing about the compiler.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const install = join(homedir(), ".pi/agent/install");
const version = readFileSync(join(install, "current-version"), "utf8").trim();
const nodeModules = join(install, "releases", version, "node_modules");
const piRoot = join(nodeModules, "@earendil-works/pi-coding-agent/package.json");
const { createJiti } = createRequire(piRoot)("jiti");

// Pi's packages are not resolvable from the extension's folder, so point at the install, as pi does
const alias: Record<string, string> = {};
for (const name of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "@earendil-works/pi-ai", "typebox"]) {
  const pkg = join(nodeModules, name);
  try {
    const { main, module, exports } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
    const entry = typeof exports === "string" ? exports : exports?.["."]?.import ?? exports?.["."]?.default ?? exports?.["."] ?? module ?? main ?? "dist/index.js";
    alias[name] = join(pkg, typeof entry === "string" ? entry : "dist/index.js");
  } catch {
    // Not installed under that name: a file that needs it will say so
  }
}
const jiti = createJiti(pathToFileURL(import.meta.filename).href, { moduleCache: false, alias });

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "bash-diff");
const files = readdirSync(here).filter((f) => f.endsWith(".ts")).sort();
const rejected: string[] = [];
const unloadable: string[] = [];
for (const file of files) {
  try {
    await jiti.import(join(here, file));
  } catch (error) {
    const message = String((error as Error).message ?? error).split("\n")[0];
    if (/Cannot find (module|package)|ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED/.test(message)) unloadable.push(`${file}: ${message}`);
    else rejected.push(`${file}: ${message}`);
  }
}
for (const line of unloadable) console.warn(`not loaded (not a compile error): ${line}`);
for (const line of rejected) console.error(`REJECTED ${line}`);
console.log(rejected.length === 0 ? `ok: pi's loader accepts ${files.length - unloadable.length} of ${files.length} files` : `${rejected.length} files rejected`);
process.exit(rejected.length === 0 ? 0 : 1);
