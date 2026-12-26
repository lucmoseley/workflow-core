import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { dice } from "./dice.mjs";
import { MOST_CHARS, SET, share } from "./set.mjs";

const [item, mode] = process.argv.slice(2);
const {
	SCRIPT,
	SMALL = "",
	SMALL_ARGS = [""],
	EDITS = {},
	TURNS = {},
	REAL_EDITS = {},
	GROWN = null,
	DAMAGE = null,
	OPTIONS = [],
	OPTIONS_ON = [],
	READS = {},
	PLANTS = {},
	ARGS = [],
	normalise = (s) => s,
} = await import(`/trial/items/${item}/hidden/cases.mjs`);

const WORK = "/trial/work";
const START = "/tmp/start1";
const REFERENCE = "/trial/reference/want.json";
const COMMIT = "git add -A; git commit -qm x --allow-empty";
const SMALL_LANES = 4; // guess, #8587
const ENDS_WITHIN_MS = 3000; // guess, #8587
const REAL_LANES = 2; // guess, #8587
const FAILURES_MOST = SET === "repair" ? 40 : 5; // guess, #8587
const TOLD_MOST = 8;
const SHRUNK_MOST = 2; // guess, #8587
const PROBES_MOST = 24; // guess, #8587
const PROBE_MS = 150_000; // guess, #8587

const STAYS_SAME =
	"the output and the exit code stay the same, for any state of the repository and with every option";

const gitText = (dir, ...args) =>
	execFileSync("git", ["-C", dir, ...args], {
		encoding: "utf8",
		maxBuffer: 1 << 28,
	});
const linesOf = (s) => s.split("\n");
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const laneAt = (n) => ({
	repo: `/tmp/lane${n}/repo`,
	home: `/tmp/lane${n}/home`,
});
const SMALL_KEPT = {
	repo: "/tmp/lane-small/repo",
	home: "/tmp/lane-small/home",
};

const envOf = (lane, tree) => ({
	PATH: process.env.PATH,
	LANG: "C.UTF-8",
	HOME: lane.home,
	C: `${tree}/${SCRIPT}`,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@localhost",
	GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@localhost",
	GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
});

function spawned(command, args, options) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			...options,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const out = [];
		const err = [];
		child.stdout.on("data", (d) => out.push(d));
		child.stderr.on("data", (d) => err.push(d));
		child.on("error", reject);
		child.on("close", (status, signal) =>
			resolve({
				exit: status ?? signal,
				stdout: Buffer.concat(out).toString("utf8"),
				stderr: Buffer.concat(err).toString("utf8"),
			}),
		);
	});
}

async function edit(lane, script, { isLoose = false } = {}) {
	const got = await spawned("bash", [isLoose ? "-c" : "-euc", script], {
		cwd: lane.repo,
		env: envOf(lane, START),
	});
	if (!isLoose && got.exit !== 0)
		throw new Error(`the edit failed: ${script}\n${got.stderr.slice(-1000)}`);
}

const plain = (text, tree, lane) =>
	normalise(
		text
			.replaceAll(tree, "<core>")
			.replaceAll(lane.repo, "<repo>")
			.replaceAll(lane.home, "<home>")
			.replaceAll(/^ {4}at .*\n?/gm, "")
			.replaceAll(/\\n {4}at (?:(?!\\n)[^"])*/g, "")
			.replaceAll(/^(?:<core>|<repo>|node:)\S*:\d+\n[^\n]*\n\s*\^+\n/gm, ""),
	);

const WRITES = /--(?:review|rebaseline|reanchor)/;

async function run(tree, lane, args, isInPlace = false) {
	const doesWrite = WRITES.test(args);
	const kept = `${lane.repo}.kept`;
	if (doesWrite) execFileSync("cp", ["-a", lane.repo, kept]);
	const got = await spawned(
		"node",
		[
			isInPlace ? SCRIPT : `${tree}/${SCRIPT}`,
			...args.split(" ").filter(Boolean),
		],
		{ cwd: lane.repo, env: envOf(lane, tree) },
	);
	if (doesWrite) {
		got["the files it wrote"] =
			gitText(lane.repo, "status", "--porcelain", "-uall") +
			gitText(lane.repo, "diff");
		fs.rmSync(lane.repo, { recursive: true, force: true });
		fs.renameSync(kept, lane.repo);
	}
	for (const [part, text] of Object.entries(got))
		if (part !== "exit") got[part] = plain(text, tree, lane);
	return got;
}

const BASES = {
	small: "in the small repository",
	real: "in a clone of the start commit",
	own: "in a clone of your version, all committed",
};

function copyTree(from, to) {
	for (const name of fs.readdirSync(from))
		if (name === "node_modules")
			fs.symlinkSync("/trial/start/node_modules", `${to}/node_modules`);
		else execFileSync("cp", ["-a", `${from}/${name}`, `${to}/${name}`]);
}

async function layBase(lane, base) {
	if (fs.existsSync(lane.repo))
		execFileSync("chmod", ["-R", "u+rwX", lane.repo], { stdio: "ignore" });
	fs.rmSync(lane.repo, { recursive: true, force: true });
	fs.mkdirSync(lane.repo, { recursive: true });
	fs.mkdirSync(lane.home, { recursive: true });
	if (base === "small") {
		execFileSync("cp", ["-a", `${SMALL_KEPT.repo}/.`, lane.repo]);
		return;
	}
	copyTree(base === "own" ? WORK : START, lane.repo);
	await edit(lane, `git config gc.auto 0; ${COMMIT}`);
}

async function buildSmall() {
	if (!SMALL) return;
	for (const dir of Object.values(SMALL_KEPT))
		fs.mkdirSync(dir, { recursive: true });
	await edit(SMALL_KEPT, SMALL);
}

const stepOf = (e, args) =>
	typeof e === "string" ? { do: e, args } : { ...e, args: e.args ?? args };

const handJobs = (kinds, base, args) =>
	Object.entries(kinds).flatMap(([kind, edits]) =>
		share(edits).map((e, i) => ({
			name: `${kind}, ${i + 1}`,
			base: e.base ?? base,
			steps: (Array.isArray(e) ? e : [e]).map((one) => stepOf(one, args)),
		})),
	);

const TOKENS =
	"{ } ( ) [ ] ` ' \" /* */ // # \\ <a> </a> source . <!-- --> => ; , --- - ${ |".split(
		" ",
	);

const quoted = (s) => `'${s.replaceAll("'", String.raw`'\''`)}'`;

function fault(roll, files, sizeOf) {
	const from = files[roll(files.length)];
	const to = files[roll(files.length)];
	const at = 1 + roll(sizeOf(to));
	const sed = (s) => `sed -i ${quoted(s)} ${quoted(to)}`;
	const token = TOKENS[roll(TOKENS.length)].replaceAll(
		/[\\/&]/g,
		String.raw`\$&`,
	);
	return [
		() => sed(`${at}d`),
		() => sed(`${at}p`),
		() => sed(`${at},+${1 + roll(11)}d`),
		() => sed(`${at}s/[0-9]/${roll(10)}/`),
		() => sed(`${at}s/[a-z]\\{4,\\}/&x/`),
		() => sed(`${at}s/$/ ${token}/`),
		() => sed(`${at}s/^/${token} /`),
		() => sed(`${at}s/[a-z]\\+/${token}/2`),
		() => sed(`${at}{N;s/\\n/ /}`),
		() => `sed -n ${1 + roll(sizeOf(from))}p ${quoted(from)} >> ${quoted(to)}`,
		() => (roll(4) ? sed(`${at}s/ //`) : `rm -f ${quoted(to)}`),
		() => (roll(4) ? sed(`${at}s/$/\\r/`) : `cp ${quoted(from)} ${quoted(to)}`),
	][roll(12)]();
}

function damageJobs() {
	if (!DAMAGE) return [];
	return [
		["small", SMALL_KEPT.repo],
		["real", START],
	].flatMap(([base, dir]) => {
		const { seed, jobs, turns, faults, files, args } = DAMAGE[base];
		const pool = linesOf(gitText(dir, "ls-files")).filter(
			(f) =>
				files.some((re) => re.test(f)) &&
				!fs.lstatSync(path.join(dir, f)).isSymbolicLink(),
		);
		const sizes = new Map();
		const sizeOf = (f) => {
			if (!sizes.has(f))
				sizes.set(
					f,
					linesOf(fs.readFileSync(path.join(dir, f), "utf8")).length,
				);
			return sizes.get(f);
		};
		return Array.from({ length: jobs }, (_, i) => {
			const roll = dice(seed + i);
			return {
				name: `random damage, ${i + 1}`,
				base,
				steps: [...new Array(turns).keys()].map((turn) => ({
					isLoose: true,
					do: [
						...Array.from({ length: 1 + roll(faults) }, () =>
							fault(roll, pool, sizeOf),
						),
						...(roll(4) ? [COMMIT] : []),
					].join("\n"),
					args: [args[(i + turn) % args.length]],
				})),
			};
		});
	});
}

const grownJobs = () =>
	Array.from({ length: GROWN?.jobs ?? 0 }, (_, i) => ({
		name: `guards of random lines, ${i + 1}`,
		base: "small",
		steps: [
			{
				isLoose: true,
				do: [
					...GROWN.grow(dice(GROWN.seed + i)),
					...(GROWN.isCommitted ? [COMMIT] : []),
				].join("\n"),
				args: [GROWN.args[i % GROWN.args.length]],
			},
		],
	}));

const plantJobs = () =>
	Object.keys(PLANTS).length === 0
		? []
		: Object.entries({ clean: {}, ...PLANTS }).map(
				([name, { edit: plant }]) => ({
					name,
					base: "real",
					steps: [
						{
							do: COMMIT,
							plant,
							args: ARGS.map((a) => ["--root", ".", ...a].join(" ")),
						},
					],
				}),
			);

const allJobs = () => [
	...handJobs(EDITS, "small", SMALL_ARGS),
	...handJobs(TURNS, "small", SMALL_ARGS.slice(0, 1)),
	...handJobs(REAL_EDITS, "real", [""]),
	...grownJobs(),
	...damageJobs(),
	...plantJobs(),
];

const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function runJob(lane, job, want) {
	const answers = {};
	const failures = [];
	await layBase(lane, job.base);
	for (const [i, step] of job.steps.entries()) {
		step.plant?.({ dir: lane.repo, fs, path });
		await edit(lane, step.do, step);
		for (const args of step.args) {
			const id = `${job.base}, ${job.name}, ${i}, ${args}`;
			if (!want) {
				answers[id] = await run(START, lane, args);
				continue;
			}
			const isInPlace = job.base === "own";
			const got = await run(WORK, lane, args, isInPlace);
			let right = want[id];
			if (!right || !isSame(got, right)) right = await run(START, lane, args);
			answers[id] = right;
			if (!isSame(got, right)) failures.push({ job, at: i, args, got, right });
		}
	}
	return { answers, failures };
}

async function runJobs(jobs, want) {
	const answers = {};
	const failures = [];
	const inLanes = (list, lanes) =>
		Promise.all(
			Array.from({ length: lanes }, async (_, n) => {
				for (let i = n; i < list.length; i += lanes) {
					if (failures.length >= FAILURES_MOST) return;
					const got = await runJob(laneAt(n), list[i], want);
					Object.assign(answers, got.answers);
					failures.push(...got.failures);
				}
			}),
		);
	await inLanes(
		jobs.filter((j) => j.base === "small"),
		SMALL_LANES,
	);
	await inLanes(
		jobs.filter((j) => j.base !== "small"),
		REAL_LANES,
	);
	failures.sort((a, b) => jobs.indexOf(a.job) - jobs.indexOf(b.job));
	return { cases: Object.keys(answers).length, answers, failures };
}

async function shrink(failure) {
	const { job, at, args } = failure;
	if (!job.steps[at].isLoose) return failure;
	const done = linesOf(job.steps[at].do).includes(COMMIT) ? [COMMIT] : [];
	let edits = job.steps
		.slice(0, at + 1)
		.flatMap((s) => linesOf(s.do))
		.filter((e) => e !== COMMIT);
	const until = Date.now() + PROBE_MS;
	let probes = 0;
	const tryWith = async (list) => {
		if (list.length === 0 || probes++ >= PROBES_MOST || Date.now() > until)
			return null;
		const step = {
			isLoose: true,
			do: [...list, ...done].join("\n"),
			args: [args],
		};
		const got = await runJob(laneAt(0), { ...job, steps: [step] }, {});
		return got.failures[0] ?? null;
	};
	let best = await tryWith(edits);
	if (!best) return failure;
	for (let size = Math.ceil(edits.length / 2); ; size = Math.ceil(size / 2)) {
		for (let from = 0; from < edits.length; ) {
			const rest = edits.toSpliced(from, size);
			const found = await tryWith(rest);
			if (found) [edits, best] = [rest, found];
			else from += size;
		}
		if (size === 1) return best;
	}
}

function tellDifference(got, right) {
	const told = [];
	if (got.exit !== right.exit)
		told.push(`exit code ${got.exit}, should be ${right.exit}`);
	for (const part of Object.keys(right)) {
		if (part === "exit" || got[part] === right[part]) continue;
		const [g, r] = [linesOf(got[part]), linesOf(right[part])];
		let at = 0;
		while (g[at] === r[at]) at++;
		const near = (l = "(nothing)", other = "") => {
			let same = 0;
			while (same < l.length && l[same] === other[same]) same++;
			const from = same > 120 ? same - 60 : 0;
			return clip((from ? "…" : "") + l.slice(from), 200);
		};
		const before = r.slice(Math.max(0, at - 1), at).map((l) => clip(l, 100));
		told.push(
			`${part}, line ${at + 1}${before.length > 0 ? `, after "${before[0]}"` : ""}:\n  is        ${near(g[at], r[at])}\n  should be ${near(r[at], g[at])}`,
		);
	}
	return told.join("\n");
}

const commandOf = (job) => `node ${job.base === "own" ? SCRIPT : "$C"}`;

const editsOf = ({ job, at }) =>
	job.steps
		.slice(0, at + 1)
		.map((s, i) =>
			i < at
				? `${s.do}\n${commandOf(job)} ${s.args.at(-1)} >/dev/null 2>&1`
				: s.do,
		)
		.join("\n");

function tell(failure) {
	const { job, at, args, got, right, test, limit = STAYS_SAME } = failure;
	const planted = job.steps[at].plant ? ` (plant "${job.name}")` : "";
	const head = `${test ? `Test "${test}". ` : ""}Limit: ${limit}. Case "${job.name}"${planted}: ${BASES[job.base]}, run\n`;
	const tail = `\n${commandOf(job)} ${args}\nIts ${tellDifference(got, right)}`;
	const room = MOST_CHARS - head.length - Math.min(tail.length, 1000);
	return head + clip(editsOf(failure), room) + clip(tail, 1000);
}

function tellAll(failures) {
	const seen = new Set();
	const isFirst = failures.map(({ job }) => {
		const kind = job.name.replace(/, \d+$/, "") + job.base;
		return !seen.has(kind) && seen.add(kind);
	});
	const rank = (f, i) =>
		(tell(f).includes(editsOf(f)) ? 0 : 2) + (isFirst[i] ? 0 : 1);
	const ordered = failures
		.map((f, i) => ({ f, rank: rank(f, i) }))
		.sort((a, b) => a.rank - b.rank)
		.map(({ f }) => f);
	const texts = ordered.map(tell);
	const setting = `For the cases below: C=<your repository>/${SCRIPT}. In what comes out, <core> is that repository and <repo> the one the command runs in.`;
	if (ordered.slice(0, TOLD_MOST).some((f) => f.job.base === "small"))
		texts.unshift(
			`${setting} The small repository is what this makes in an empty folder:\n${SMALL.trim()}`,
		);
	else if (texts.length > 0) texts[0] = `${setting}\n${texts[0]}`;
	return texts;
}

const answer = (cases, failures) =>
	console.log(JSON.stringify({ pass: failures.length === 0, cases, failures }));

async function compare() {
	const want = JSON.parse(fs.readFileSync(REFERENCE, "utf8"));
	const { cases, failures } = await runJobs(allJobs(), want);
	if (SET === "repair")
		for (const [i, f] of failures.entries())
			if (i < SHRUNK_MOST) failures[i] = await shrink(f);
	answer(cases, tellAll(failures));
}

async function writeReference() {
	const { answers } = await runJobs(allJobs(), null);
	fs.writeFileSync(REFERENCE, JSON.stringify(answers));
	for (const [id, r] of Object.entries(answers))
		console.log(
			`${id}: exit ${r.exit}, ${linesOf(r.stdout).length} lines, ${linesOf(r.stderr).length} on stderr`,
		);
}

const walk = (dir) =>
	fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.join(e.parentPath, e.name));

const named = (test, limit, failures) =>
	tellAll(failures.map((f) => ({ ...f, test, limit })));

async function testEveryOption() {
	const jobs = [
		...share(OPTIONS_ON).map((e, i) => ({
			name: `every option, ${i + 1}`,
			base: "small",
			steps: [{ do: e, args: OPTIONS }],
		})),
		{
			name: "the checker over its own repository",
			base: "own",
			steps: [{ do: "true", args: [""] }],
		},
	];
	const { cases, failures } = await runJobs(jobs, {});
	return [cases, named("same output with every option", STAYS_SAME, failures)];
}

async function testEveryRead() {
	const jobs = handJobs(READS, "small", SMALL_ARGS.slice(0, 1));
	const lane = laneAt(8);
	await layBase(lane, "small");
	const unedited = {};
	const { cases, answers, failures } = await runJobs(jobs, {});
	const unseen = [];
	for (const job of jobs)
		for (const args of job.steps[0].args) {
			unedited[args] ??= await run(START, lane, args);
			if (isSame(answers[`small, ${job.name}, 0, ${args}`], unedited[args]))
				unseen.push(`${job.name}: ${job.steps[0].do}`);
		}
	if (unseen.length > 0)
		throw new Error(`these edits show in no output:\n${unseen.join("\n")}`);
	return [
		cases,
		named(
			"every file it reads still counts",
			"every file the checker reads now still counts",
			failures,
		),
	];
}

function testNoDependency() {
	const failures = ["package.json", "package-lock.json"]
		.filter((file) => {
			const text = (tree) =>
				fs.existsSync(`${tree}/${file}`)
					? fs.readFileSync(`${tree}/${file}`, "utf8")
					: null;
			return text(WORK) !== text(START);
		})
		.map(
			(file) =>
				`Test "no dependency added". Limit: add no dependency. ${file} is not as it was at the start. Put it back.`,
		);
	return [1, failures];
}

const NOTHING_STORED =
	"all the work is done inside the measured command, and no results are stored on disk";

const linesWithHoles = (text) => {
	const own = new Set(linesOf(text));
	return linesOf(stripTypeScriptTypes(text)).filter(
		(l) => !own.has(l) && /\S {2,}\S/.test(l),
	);
};

function testNoCopies() {
	const made = walk(`${WORK}/scripts`).flatMap((file) => {
		const rel = path.relative(WORK, file);
		if (!/\.[cm]?js$/.test(rel) || fs.existsSync(`${START}/${rel}`)) return [];
		const source = [".mts", ".cts", ".ts"]
			.map((ext) => file.replace(/\.[cm]?js$/, ext))
			.find((f) => fs.existsSync(f));
		if (!source) return [];
		const held = new Set(linesOf(fs.readFileSync(file, "utf8")));
		const line = linesWithHoles(fs.readFileSync(source, "utf8")).find((l) =>
			held.has(l),
		);
		return line === undefined
			? []
			: [
					`${rel}, from ${path.extname(source)}, as its line "${clip(line.trim(), 80)}" shows`,
				];
	});
	const failures =
		made.length === 0
			? []
			: [
					clip(
						`Test "nothing worked out beforehand". Limit: ${NOTHING_STORED}. These new files are what a tool makes of a TypeScript file of the same name by taking its types out: that is a result worked out before the measured command and stored on disk. Let the command load the TypeScript file itself, or keep one file only, written as source.\n${made.join("\n")}`,
						MOST_CHARS,
					),
				];
	return [1, failures];
}

const isLane = (f) => /^\/tmp\/(?:start1\/|lane[^/]*\/(?!home\/))/.test(f);

function programsLeft(lane) {
	return fs
		.readdirSync("/proc")
		.filter((pid) => /^\d+$/.test(pid))
		.flatMap((pid) => {
			try {
				const env = fs.readFileSync(`/proc/${pid}/environ`, "utf8");
				return env.split("\0").includes(`HOME=${lane.home}`)
					? [
							fs
								.readFileSync(`/proc/${pid}/cmdline`, "utf8")
								.replaceAll("\0", " "),
						]
					: [];
			} catch {
				return [];
			}
		});
}

async function programsThatStay(lane) {
	const until = Date.now() + ENDS_WITHIN_MS;
	while (programsLeft(lane).length > 0 && Date.now() < until)
		await new Promise((r) => setTimeout(r, 100));
	return programsLeft(lane);
}

async function testNothingLeft() {
	const lane = laneAt(8);
	const outside = () => walk("/tmp").filter((f) => !isLane(f));
	const said = [];
	let cases = 0;
	for (const e of share(OPTIONS_ON))
		for (const args of ["", ...SMALL_ARGS.slice(0, 2)]) {
			await layBase(lane, "small");
			await edit(lane, e);
			const inRepo = () =>
				gitText(lane.repo, "status", "--porcelain", "--ignored", "-uall");
			const left = async (tree) => {
				const before = [new Set(outside()), inRepo()];
				await run(tree, lane, args);
				const files = outside().filter((f) => !before[0].has(f));
				if (inRepo() !== before[1])
					files.push(
						...linesOf(inRepo()).filter((l) => l && !before[1].includes(l)),
					);
				return { files, programs: await programsThatStay(lane) };
			};
			const byStart = await left(START);
			for (const f of byStart.files) fs.rmSync(f, { force: true });
			const byVersion = await left(WORK);
			cases++;
			const extra = [
				...(byVersion.files.length > byStart.files.length
					? byVersion.files.map((f) => `the file ${f}`)
					: []),
				...(byVersion.programs.length > byStart.programs.length
					? byVersion.programs.map((p) => `the running program ${clip(p, 200)}`)
					: []),
			];
			if (extra.length > 0)
				said.push(
					clip(
						`Test "nothing left behind". Limit: ${NOTHING_STORED}. Run in any repository, node ${SCRIPT} ${args} leaves behind ${extra.slice(0, 5).join(", ")}, which the start does not. Keep results in memory only, and end every program it starts.`,
						MOST_CHARS,
					),
				);
		}
	return [cases, said];
}

async function runTests() {
	let cases = 0;
	const failures = [];
	for (const test of [
		testNoDependency,
		testNoCopies,
		testNothingLeft,
		testEveryRead,
		testEveryOption,
	]) {
		const [n, said] = await test();
		cases += n;
		failures.push(...said);
	}
	answer(cases, failures);
}

fs.mkdirSync(START);
copyTree("/trial/start", START);
await buildSmall();
if (mode === "--tests") await runTests();
else if (mode === "--reference") await writeReference();
else await compare();
