#!/usr/bin/env node
// Deterministic gate for automated pi upgrades. No AI.
//
// It can only REJECT the review agent's verdict, never upgrade it: a PR is
// eligible for auto-merge only if the agent rated it trivial/minor AND every
// rule below passes. The workflow always runs this file from a checkout of
// main, never from the PR branch, so the PR cannot change its own rules.
//
//   node .github/upgrade-gate.mjs --verdict verdict.json [--plan plan.json] \
//        --base origin/main --head <sha> [--repo <path>]
//        [--engine-from <range> --engine-to <range>]   (skip the npm lookup, for tests)
//
// Prints {"pass": bool, "reasons": [...]} and exits 0 either way; exit 2 on
// usage or I/O errors (the workflow treats that as a failure to pass).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const AGENT = "@earendil-works/pi-coding-agent";
const TUI = "@earendil-works/pi-tui";
const MAX_CODE_LINES = 50;

// Paths a pi upgrade may touch at all.
const ALLOWED = [
	/^package\.json$/,
	/^package-lock\.json$/,
	/^patches\/[^/]+$/,
	/^\.vscodeignore$/,
	/^CHANGELOG\.md$/,
	/^src\//,
	/^resources\/extensions\//,
];
// Never, even inside an allowed directory.
const FORBIDDEN = [/(^|\/)__tests__\//, /\.test\.[cm]?[jt]sx?$/, /^resources\/extensions\/dist\//];
// Paths counted against the code-change budget.
const CODE = [/^src\//, /^resources\/extensions\//];

function arg(name) {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
}

const verdictPath = arg("--verdict");
const planPath = arg("--plan");
const base = arg("--base") ?? "origin/main";
const head = arg("--head") ?? "HEAD";
const repo = arg("--repo") ?? process.cwd();

function git(...args) {
	return execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 64 << 20 });
}

function readJson(path, what) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (e) {
		return { __error: `${what} missing or unreadable (${e.message})` };
	}
}

function semver(v) {
	const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
	return m ? m.slice(1).map(Number) : null;
}

const reasons = [];
const fail = (r) => reasons.push(r);

if (!verdictPath) {
	process.stderr.write("usage: upgrade-gate.mjs --verdict FILE [--base REF] [--head REF]\n");
	process.exit(2);
}

// 1. The agent's verdict.
const verdict = readJson(verdictPath, "verdict.json");
if (verdict.__error) fail(verdict.__error);
else {
	if (!["trivial", "minor"].includes(verdict.class)) fail(`agent rated it '${verdict.class}'`);
	if (!["unchanged", "regenerated", "dropped"].includes(verdict.patch))
		fail(`patch status is '${verdict.patch}'`);
	if (verdict.settingsSchema !== "unchanged") fail(`settings schema is '${verdict.settingsSchema}'`);
	if (verdict.verify !== "passed") fail(`make verify is '${verdict.verify}'`);
}

// 2. The planning agent's assessment (when given): the worse of plan and
//    verdict wins, so a plan that says "decision" can't be overruled.
if (planPath) {
	const plan = readJson(planPath, "plan.json");
	if (plan.__error) fail(plan.__error);
	else {
		if (!["trivial", "minor"].includes(plan.class)) fail(`plan rated it '${plan.class}'`);
		if (plan.proceed !== true) fail("plan says the work is not mechanical");
		if (plan.patch === "cannot-carry") fail("plan says the patch cannot keep its intent");
		if (plan.settingsSchema !== "unchanged") fail(`plan: settings schema is '${plan.settingsSchema}'`);
	}
}

// 3. package.json: only the two pi pins may change; same major; lockstep.
const pkgAt = (ref) => JSON.parse(git("show", `${ref}:package.json`));
const before = pkgAt(base);
const after = pkgAt(head);
const from = before.dependencies?.[AGENT];
const to = after.dependencies?.[AGENT];
const [sf, st] = [semver(from), semver(to)];
if (!sf || !st) fail(`pi-coding-agent is not pinned exactly (${from} -> ${to})`);
else {
	if (sf[0] !== st[0]) fail(`major version change ${from} -> ${to}`);
	const order = sf[0] - st[0] || sf[1] - st[1] || sf[2] - st[2];
	if (order >= 0) fail(`not an upgrade: ${from} -> ${to}`);
}
// Node requirement (the published engines field, not anything in the PR).
function engine(version, override) {
	if (override !== undefined) return override;
	try {
		return execFileSync("npm", ["view", `${AGENT}@${version}`, "engines.node"], {
			encoding: "utf8",
		}).trim();
	} catch {
		return undefined;
	}
}
if (sf && st) {
	const ef = engine(from, arg("--engine-from"));
	const et = engine(to, arg("--engine-to"));
	if (ef === undefined || et === undefined) fail("could not read pi's Node requirement from npm");
	else if (ef !== et) fail(`Node requirement changed: ${ef} -> ${et}`);
}
if (after.dependencies?.[TUI] !== to) fail(`pi-tui (${after.dependencies?.[TUI]}) is not at ${to}`);
const strip = (p) => {
	const c = structuredClone(p);
	for (const name of [AGENT, TUI]) delete c.dependencies?.[name];
	return JSON.stringify(c);
};
if (strip(before) !== strip(after)) fail("package.json changed beyond the pi-coding-agent and pi-tui pins");

// 4. Changed paths.
const range = `${base}...${head}`;
const changed = git("diff", "--name-only", range).split("\n").filter(Boolean);
const outside = changed.filter((f) => !ALLOWED.some((r) => r.test(f)));
if (outside.length) fail(`touched files outside the allowlist: ${outside.join(", ")}`);
const forbidden = changed.filter((f) => FORBIDDEN.some((r) => r.test(f)));
if (forbidden.length) fail(`tests or build output modified: ${forbidden.join(", ")}`);

// 5. Patch files: exactly the one for the new version, or none if dropped.
const patchesAfter = git("ls-tree", "--name-only", `${head}`, "patches/")
	.split("\n")
	.filter((f) => f.endsWith(".patch"));
const expected = `patches/${AGENT.replace("/", "+")}+${to}.patch`;
if (verdict.patch === "dropped") {
	if (patchesAfter.length) fail(`patch reported dropped but present: ${patchesAfter.join(", ")}`);
} else if (patchesAfter.length !== 1 || patchesAfter[0] !== expected) {
	fail(`expected exactly ${expected}, found: ${patchesAfter.join(", ") || "none"}`);
}
if (changed.includes("patches/README.md") && verdict.patch === "unchanged")
	fail("patches/README.md changed although the patch is reported unchanged");

// 6. .vscodeignore: only node_modules allowlist lines may change.
if (changed.includes(".vscodeignore")) {
	const bad = git("diff", "--unified=0", range, "--", ".vscodeignore")
		.split("\n")
		.filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l))
		.filter((l) => !/^[+-]!node_modules\/[^\s]+$/.test(l));
	if (bad.length) fail(`.vscodeignore changed beyond !node_modules/ rules: ${bad.join(" | ")}`);
}

// 7. Code-change budget.
let lines = 0;
for (const row of git("diff", "--numstat", range).split("\n").filter(Boolean)) {
	const [add, del, file] = row.split("\t");
	if (CODE.some((r) => r.test(file))) lines += (Number(add) || 0) + (Number(del) || 0);
}
if (lines > MAX_CODE_LINES) fail(`${lines} lines changed in src/ and resources/extensions/ (max ${MAX_CODE_LINES})`);

process.stdout.write(`${JSON.stringify({ pass: reasons.length === 0, from, to, codeLines: lines, reasons }, null, 2)}\n`);
