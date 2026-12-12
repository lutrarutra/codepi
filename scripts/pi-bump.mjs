#!/usr/bin/env node
// Deterministic half of the automated pi upgrade (.github/workflows/pi-upgrade.yml).
// No AI here: everything this script does is mechanical and repeatable.
//
//   node scripts/pi-bump.mjs detect [--min-age-hours 48]
//     Prints JSON {current, target, majorChange} where target is the newest
//     stable pi-coding-agent release that is newer than the pinned one and at
//     least --min-age-hours old (null when there is none).
//
//   node scripts/pi-bump.mjs prepare <version> [--out prep.json]
//     Pins pi-coding-agent and pi-tui exactly, updates the lockfile without
//     running install scripts, renames the patch to the new version and checks
//     whether it still applies. Writes a summary JSON for the review agent and
//     the gate. It never edits the patch itself.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AGENT = "@earendil-works/pi-coding-agent";
const TUI = "@earendil-works/pi-tui";
const PATCH_DIR = join(ROOT, "patches");
const patchName = (v) => `${AGENT.replace("/", "+")}+${v}.patch`;

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(v) {
	const m = STABLE.exec(v);
	return m ? m.slice(1).map(Number) : null;
}

function cmp(a, b) {
	const [x, y] = [parse(a), parse(b)];
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
	return 0;
}

function npmView(spec, fields) {
	const out = execFileSync("npm", ["view", spec, ...fields, "--json"], {
		cwd: ROOT,
		encoding: "utf8",
	});
	return JSON.parse(out);
}

function readPkg() {
	return JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
}

function current() {
	return readPkg().dependencies[AGENT];
}

function flag(args, name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : fallback;
}

function detect(args) {
	const minAgeHours = Number(flag(args, "--min-age-hours", "48"));
	const from = current();
	const times = npmView(AGENT, ["time"]);
	const cutoff = Date.now() - minAgeHours * 3600 * 1000;
	const candidates = Object.entries(times)
		.filter(([v, t]) => parse(v) && cmp(v, from) > 0 && Date.parse(t) <= cutoff)
		.map(([v]) => v)
		.sort(cmp);
	const target = candidates.at(-1) ?? null;
	const majorChange = target ? parse(target)[0] !== parse(from)[0] : false;
	process.stdout.write(`${JSON.stringify({ current: from, target, majorChange })}\n`);
}

function setExact(text, name, version) {
	const re = new RegExp(`("${name.replace(/[/.]/g, "\\$&")}":\\s*)"[^"]*"`);
	if (!re.test(text)) throw new Error(`${name} not found in package.json`);
	return text.replace(re, `$1"${version}"`);
}

function run(cmd, args) {
	const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
	return { ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function prepare(args) {
	const to = args[0];
	if (!parse(to)) throw new Error(`prepare needs an exact x.y.z version, got ${to}`);
	const out = flag(args, "--out", null);
	const from = current();

	const meta = npmView(`${AGENT}@${to}`, ["dependencies", "engines"]);
	const fromEngines = npmView(`${AGENT}@${from}`, ["engines"]);
	const tuiRange = meta.dependencies?.[TUI];
	const tuiVersion = tuiRange?.replace(/^[\^~=]/, "") ?? null;

	// Pin both packages. pi pins its own packages exactly, so pi-tui follows
	// whatever pi-coding-agent@to depends on.
	const pkgPath = join(ROOT, "package.json");
	let text = readFileSync(pkgPath, "utf8");
	text = setExact(text, AGENT, to);
	if (tuiVersion && parse(tuiVersion)) text = setExact(text, TUI, tuiVersion);
	writeFileSync(pkgPath, text);

	// Update the lockfile. --ignore-scripts skips postinstall (patch-package),
	// which is run explicitly below to record whether the patch applies.
	const install = run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"]);
	if (!install.ok) {
		process.stderr.write(install.output);
		throw new Error("npm install failed");
	}

	// Rename the patch: patch-package matches it by the version in its name.
	const oldPatch = patchName(from);
	const newPatch = patchName(to);
	let patchRenamed = false;
	if (from !== to && existsSync(join(PATCH_DIR, oldPatch))) {
		execFileSync("git", ["mv", join("patches", oldPatch), join("patches", newPatch)], {
			cwd: ROOT,
		});
		patchRenamed = true;
	}
	const patches = readdirSync(PATCH_DIR).filter((f) => f.endsWith(".patch"));

	const apply = run("npx", ["--no-install", "patch-package", "--error-on-fail"]);

	const summary = {
		package: AGENT,
		from,
		to,
		piTuiFrom: readPkgFromGit(TUI),
		piTuiTo: tuiVersion,
		lockstep: tuiVersion === to,
		majorChange: parse(to)[0] !== parse(from)[0],
		nodeEngineFrom: fromEngines?.node ?? null,
		nodeEngine: meta.engines?.node ?? null,
		patches,
		patchRenamed,
		patchApplies: apply.ok,
		patchOutput: apply.ok ? "" : apply.output.slice(-4000),
	};
	const json = `${JSON.stringify(summary, null, 2)}\n`;
	if (out) writeFileSync(out, json);
	process.stdout.write(json);
}

function readPkgFromGit(name) {
	try {
		const text = execFileSync("git", ["show", "HEAD:package.json"], {
			cwd: ROOT,
			encoding: "utf8",
		});
		return JSON.parse(text).dependencies[name] ?? null;
	} catch {
		return null;
	}
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "detect") detect(rest);
else if (mode === "prepare") prepare(rest);
else {
	process.stderr.write("usage: pi-bump.mjs detect [--min-age-hours N] | prepare <version> [--out file]\n");
	process.exit(2);
}
