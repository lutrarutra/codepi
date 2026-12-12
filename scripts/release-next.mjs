#!/usr/bin/env node
// Used by .github/workflows/release-pr.yml.
//
//   node scripts/release-next.mjs check
//     Prints the "## Unreleased" section of CHANGELOG.md (empty if none).
//
//   node scripts/release-next.mjs cut <version>
//     Renames "## Unreleased" to "## <version>" and opens a fresh, empty
//     "## Unreleased" above it. Does not touch package.json (npm version does).
//
//   node scripts/release-next.mjs next <latest-tag> [patch|minor|major]
//     Prints the next version after the tag (leading "v" optional).

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const CHANGELOG = join(resolve(import.meta.dirname, ".."), "CHANGELOG.md");
const HEADING = /^## Unreleased[ \t]*$/m;

function unreleased(text) {
	const m = HEADING.exec(text);
	if (!m) return { start: -1, body: "" };
	const start = m.index + m[0].length;
	const rest = text.slice(start);
	const next = /^## /m.exec(rest);
	return { start: m.index, body: (next ? rest.slice(0, next.index) : rest).trim() };
}

const [mode, ...args] = process.argv.slice(2);
const text = readFileSync(CHANGELOG, "utf8");

if (mode === "check") {
	process.stdout.write(unreleased(text).body);
} else if (mode === "cut") {
	const version = args[0];
	if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`bad version ${version}`);
	if (!unreleased(text).body) throw new Error("nothing under ## Unreleased");
	writeFileSync(CHANGELOG, text.replace(HEADING, `## Unreleased\n\n## ${version}`));
} else if (mode === "next") {
	const [tag, bump = "patch"] = args;
	const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? "");
	if (!m) throw new Error(`bad tag ${tag}`);
	let [x, y, z] = m.slice(1).map(Number);
	if (bump === "major") [x, y, z] = [x + 1, 0, 0];
	else if (bump === "minor") [y, z] = [y + 1, 0];
	else if (bump === "patch") z += 1;
	else throw new Error(`bad bump ${bump}`);
	process.stdout.write(`${x}.${y}.${z}\n`);
} else {
	process.stderr.write("usage: release-next.mjs check | cut <version> | next <tag> [patch|minor|major]\n");
	process.exit(2);
}
