# Changelog

## [0.1.1] - 2026-12-04

- Add a gallery preview image to the package manifest.

## [0.1.0] - 2026-12-02

First packaged version.

- Each `bash` call is shown as its script, the files it changed (a diff per
  file), the files it read, and its output. The stock tool is untouched.
- Changes come from git snapshots taken around the command, so any command
  counts, not only the ones the parser understands.
- Click an item to open it (fullscreen mode); the expand key
  (`app.tools.expand`) opens everything. In regular mode a hint names the key.
- Options in `~/.pi/agent/bash-diff.json` and `<project>/.pi/bash-diff.json`.
