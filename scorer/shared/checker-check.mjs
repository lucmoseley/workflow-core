// Hidden check for an item that is one of the repo's own checkers: the version's checker must
// print, and exit, just as the start code's does, over copies of the repo with planted faults.
//   node checker-check.mjs <item> [--reference]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [item, mode] = process.argv.slice(2);
const {
	SCRIPT,
	FILES,
	PLANTS,
	ARGS = [[]],
	SKIP = [],
} = await import(`/trial/items/${item}/hidden/cases.mjs`);
const REFERENCE = "/trial/reference/want.json";
const TARGET = "/tmp/target";

/** A small generator, so one seed always plants the same faults. */
function dice(seed) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	return (n) => Math.floor(next() * n);
}

const tracked = execFileSync("git", ["-C", "/trial/start", "ls-files"], {
	encoding: "utf8",
	maxBuffer: 1 << 28,
})
	.split("\n")
	.filter(Boolean);

function mutate({ seed, count, remove = false }) {
	const roll = dice(seed);
	const pool = tracked.filter((f) => FILES.some((re) => re.test(f)));
	for (let i = 0; i < count; i++) {
		const file = path.join(TARGET, pool[roll(pool.length)]);
		if (!fs.existsSync(file)) continue;
		const lines = fs.readFileSync(file, "utf8").split("\n");
		const at = roll(lines.length);
		const what = roll(remove ? 6 : 5);
		if (what === 0) lines.splice(at, 1);
		else if (what === 1) lines.splice(at, 0, lines[at]);
		else if (what === 2) lines.splice(at, 1 + roll(12));
		else if (what === 3)
			lines[at] = lines[at].replace(/\d/, (d) => String((Number(d) + 1) % 10));
		else if (what === 4)
			lines[at] = lines[at].replace(/[a-z]{4,}/, (w) => `${w}x`);
		else fs.rmSync(file);
		if (what !== 5) fs.writeFileSync(file, lines.join("\n"));
	}
}

/** cp keeps the mount of node_modules out; the checkers read it through a link. */
function freshTarget() {
	fs.rmSync(TARGET, { recursive: true, force: true });
	fs.mkdirSync(TARGET);
	for (const name of fs.readdirSync("/trial/start"))
		if (name === "node_modules")
			fs.symlinkSync("/trial/start/node_modules", `${TARGET}/node_modules`);
		else
			execFileSync("cp", ["-a", `/trial/start/${name}`, `${TARGET}/${name}`]);
}

const cases = {
	clean: null,
	...Object.fromEntries(
		Object.entries(PLANTS).map(([name, plant]) => [
			name,
			() =>
				plant.edit ? plant.edit({ dir: TARGET, fs, path }) : mutate(plant),
		]),
	),
};

function run(tree, args) {
	const got = spawnSync(
		"node",
		[`${tree}/${SCRIPT}`, "--root", TARGET, ...args],
		{
			cwd: TARGET,
			encoding: "utf8",
			maxBuffer: 1 << 28,
			env: { ...process.env, HOME: fs.mkdtempSync("/tmp/home-") },
		},
	);
	const plain = (s) =>
		s
			.replaceAll(tree, "<core>")
			.replaceAll(/\/tmp\/home-\w+/g, "<home>")
			.split("\n")
			.filter((l) => !SKIP.some((re) => re.test(l)))
			.join("\n");
	return { status: got.status, out: plain(got.stdout), err: plain(got.stderr) };
}

const cold = mode === "--reference";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const want = cold ? {} : JSON.parse(fs.readFileSync(REFERENCE, "utf8"));
const results = {};
for (const [name, plant] of Object.entries(cases)) {
	freshTarget();
	plant?.();
	// some checkers read the commit, not the files
	for (const args of [
		["add", "-A"],
		["commit", "-q", "--no-verify", "--allow-empty", "-m", "planted"],
	])
		execFileSync("git", [
			"-C",
			TARGET,
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@localhost",
			"-c",
			"core.hooksPath=/dev/null",
			...args,
		]);
	for (const args of ARGS) {
		const id = [name, ...args].join(" ");
		results[id] = run(cold ? "/trial/start" : "/trial/work", args);
		// the date can move an answer, so the start code is asked again before a version is failed
		if (!cold && !same(results[id], want[id]))
			want[id] = run("/trial/start", args);
	}
}
if (cold) {
	fs.writeFileSync(REFERENCE, JSON.stringify(results));
	for (const [name, r] of Object.entries(results))
		console.log(
			`${name}: exit ${r.status}, ${r.out.split("\n").length} lines, ${r.err.split("\n").length} on stderr`,
		);
} else {
	const failures = [];
	for (const [name, w] of Object.entries(want)) {
		const g = results[name];
		if (g.status !== w.status)
			failures.push(
				`${name}: exit ${g.status}, not ${w.status}: ${g.err.slice(-600)}`,
			);
		for (const part of ["out", "err"]) {
			if (g[part] === w[part]) continue;
			const [a, b] = [w[part].split("\n"), g[part].split("\n")];
			const missing = a.filter((l) => !b.includes(l));
			const added = b.filter((l) => !a.includes(l));
			failures.push(
				`${name}: ${part} differs, ${missing.length} line(s) missing and ${added.length} new: ${(missing[0] ?? "").slice(0, 160)} | ${(added[0] ?? "").slice(0, 160)}`,
			);
		}
	}
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: Object.keys(want).length,
			failures,
		}),
	);
}
