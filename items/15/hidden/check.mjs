import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dice } from "/trial/shared/dice.mjs";
import { SET } from "/trial/shared/set.mjs";
import { clear, each, play, tell } from "./play.mjs";

/* The logs, the children's ends and the reader's verdicts of many made-up scenes, and the word reader's answers, against the start code's. */

const SCENES = 240; // guess, #8587
const WORLDS = 10; // guess, #8587
const WORDS = 150; // guess, #8587
const START = "/trial/start";
const WORK = "/trial/work";
const KEPT = `/trial/reference/${SET}.json`;
const GUARD = "TREE/scripts/lib/host-git-guard";

/** Names, links and words of one scene. `fixed` links are named by settled variables, `loose` ones never by an absolute path there. */
function makePlace(roll, B) {
	const pick = (list) => list[roll(list.length)];
	const letters = (n) =>
		Array.from({ length: n }, () => String.fromCharCode(97 + roll(26))).join(
			"",
		);
	const co = `${B}/co`;
	const name = () => letters(3 + roll(5));
	const [dir, file, sub] = [name(), `${name()}.js`, name()];
	const inside = [
		co,
		`${co}/${dir}`,
		`${co}/${dir}/${file}`,
		`${co}/none/${file}`,
	];
	const beyond = [
		`${B}/out`,
		`${B}/out/${sub}`,
		`${B}/none/deep/er`,
		`${B}/shut/${name()}`,
		"/usr/bin",
		B,
	];
	const odd = [" ", ":", "é", "=", "-", "."];
	const links = (at) =>
		Array.from({ length: 3 }, () => {
			const link = `${B}/${at}/${name()}${roll(4) === 0 ? pick(odd) + name() : ""}`;
			return [link, pick([...inside, ...beyond, link, "gone", `../co/${dir}`])];
		});
	const fixed = links("fixed");
	const loose = links("loose");
	const world = [
		["file", `${co}/${dir}/${file}`, "module.exports = 1;\n"],
		["dir", `${co}/node_modules/.bin`],
		["dir", `${B}/out/${sub}`],
		["dir", `${B}/home`],
		["dir", `${B}/shut`, null, 0o000],
		...[...fixed, ...loose].map(([at, to]) => ["link", at, to]),
	];
	const under = (p) =>
		pick([
			p,
			p,
			`${p}/${file}`,
			`${p}/${dir}/${file}`,
			`${p}/`,
			`${p}//x/../${sub}`,
		]);
	const absolute = (among) =>
		under(pick([...inside, ...beyond, ...among.map(([at]) => at)]));
	const relative = (among) => {
		const to = pick([
			...inside,
			...among.map(([at]) => at),
			...among.map(([at]) => at),
		]);
		const from = pick([`${B}/loose`, `${B}/out`, co, `${B}/fixed`, B]);
		const p = path.relative(from, to) || ".";
		return pick([p, p, `./${p}`, path.basename(to)]);
	};
	const spelt = (among, isLoose) => {
		const p = roll(5) < 3 ? absolute(among) : relative(among);
		const q = roll(3) ? relative(among) : absolute(among);
		return pick([
			() => p,
			() => p,
			() => p,
			() => `--${name()}=${p}`,
			() => `${p}:${q}:${B}/none`,
			() => `"${p}";'${q}'`,
			() => `{"a":"${p}","b":[1,"${q}"]}`,
			() => `-${pick(["I", "C", "xI"])}${q}`,
			() =>
				pick(["-I..", "-I.", "..", ".", "", "/", "-", "--", "=", "::", "~"]),
			() => `file://${p}`,
			() => `${co}x/${file}`,
			() => `${name()}${isLoose ? "q".repeat(270) : letters(60)}`,
			() => `${p}\n${q}`,
			() => `${p}/${new Array(roll(2) ? 90 : 900).fill(sub).join("/")}`,
		])();
	};
	return {
		pick,
		letters,
		name,
		co,
		dir,
		file,
		sub,
		fixed,
		loose,
		world,
		spelt,
		inside,
		beyond,
	};
}

function makeScene(roll, B) {
	const at = makePlace(roll, B);
	const {
		pick,
		letters,
		name,
		co,
		dir,
		file,
		sub,
		fixed,
		loose,
		world,
		spelt,
	} = at;
	const stub = name();
	const flat = (s) => s.replaceAll("\n", " ");
	const vars = Array.from(
		{ length: 1 + roll(4) },
		() => `V_${letters(3).toUpperCase()}`,
	);
	const env = Object.fromEntries(vars.map((v) => [v, spelt(fixed, false)]));
	const dirs = [
		`${B}/out`,
		`${B}/home/bin`,
		`${co}/node_modules/.bin`,
		pick(fixed)[0],
	];
	const base = process.env.PATH;
	env.PATH = [
		...(roll(3) ? [] : [GUARD]),
		...dirs.slice(0, 1 + roll(4)),
		base,
	].join(":");
	if (roll(6) === 0)
		env[pick(["GIT_DIR", "GIT_WORK_TREE", "XDG_CONFIG_HOME"])] = `${co}/.git`;
	if (roll(3) === 0) world.push(["repo", pick([co, `${B}/out/${sub}`])]);
	const script = `#!/bin/sh\ntest -e "$1"; cat "${co}/${dir}/${file}"\nexit ${roll(5)}\n`;
	world.push([
		"program",
		`${pick([`${B}/tmp`, `${co}/${dir}`, `${B}/out`])}/${stub}`,
		script,
	]);
	const stubAt = world.at(-1)[1];
	const folder = () =>
		pick([
			undefined,
			`${B}/loose`,
			`${B}/fixed`,
			`${B}/out`,
			co,
			`${co}/${dir}`,
			pick(loose)[0],
			`${B}/none`,
			`${B}/tmp`,
		]);
	const spawn = () => {
		const word = () => flat(spelt([...fixed, ...loose], true));
		const words = Array.from({ length: roll(4) }, word);
		const [program, args] = pick([
			() => ["true", words],
			() => ["true", words],
			() => ["echo", words],
			() => ["env", ["-u", "GIT_TRACE2_PARENT_SID"]],
			() => ["cat", words.slice(0, 1).filter((w) => !w.startsWith("-"))],
			() => ["sh", ["-c", `test -e "$1"; echo "$1"`, "sh", ...words]],
			() => [
				"git",
				[
					"-C",
					folder() ?? ".",
					pick(["status", "--version", "rev-parse"]),
					...(roll(2) ? ["--short"] : []),
				],
			],
			() => ["git", [pick(["--bare", "--no-pager"]), "rev-parse", "--git-dir"]],
			() => ["git", ["init", "-q", `${B}/out/${name()}`]],
			() => ["tar", ["--version"]],
			() => [
				"node",
				["-e", `require("fs").existsSync(${JSON.stringify(pick(at.inside))})`],
			],
			() => [stub, words],
			() => [stubAt, words],
			() => [name(), words],
		])();
		const step = { do: "spawn", file: program, args };
		const cwd = folder();
		if (cwd !== undefined) step.cwd = cwd;
		if (roll(3) === 0) step.later = true;
		if (roll(3) === 0)
			step.set = {
				[pick([...vars, "ONCE", "PATH", "HOME", "TAR_OPTIONS"])]: word(),
			};
		if (step.set?.PATH !== undefined)
			step.set.PATH = `${step.set.PATH}:${env.PATH}`;
		if (step.set?.TAR_OPTIONS !== undefined) step.set.TAR_OPTIONS = "--no-seek";
		if (roll(9) === 0) step.drop = [pick([...vars, "NODE_OPTIONS"])];
		if (roll(9) === 0) step.set = { ...step.set, WFC_READ_AUDIT_UNTRACED: "1" };
		if (["cat", "true", "sh"].includes(program) && roll(2)) {
			const text = spelt([...fixed, ...loose], true);
			if (!step.later) step.input = text;
			else if (program === "cat" && args.length === 0) {
				const cut = roll(text.length + 1);
				step.writes = [
					{ text: text.slice(0, cut), bytes: roll(2) === 0 },
					{ text: text.slice(cut), as: pick(["utf8", "latin1"]) },
				];
			}
		}
		return step;
	};
	/** A change to a loose link by any process, or to a settled one by the audited process. */
	const change = () => {
		const own = roll(2) === 0;
		const link = pick(own ? [...fixed, ...loose] : loose)[0];
		const does = (fn, ...args) =>
			own
				? { do: "fs", fn, args, shape: pick(["sync", "callback", "promise"]) }
				: { do: "outside", fn, args };
		const to = pick([...at.inside, ...at.beyond]);
		return pick([
			() => [does("unlink", link)],
			() => [does("unlink", link), does("symlink", to, link)],
			() => [
				does("symlink", to, `${link}.new`),
				does("rename", `${link}.new`, link),
			],
			() => [does("rm", link, { force: true })],
		])();
	};
	const steps = [spawn()];
	while (steps.length < 7) {
		const last = steps.findLast((s) => s.do === "spawn");
		steps.push(
			...pick([
				() => [spawn()],
				() => [...change(), last],
				() => [...change(), last],
				() => [...change(), spawn()],
				() => [{ do: "chdir", to: pick([co, `${B}/out`, `${B}/loose`]) }, last],
				() => [
					{
						do: "env",
						set: { [pick([...vars, "MORE"])]: flat(spelt(fixed, false)) },
					},
					last,
				],
				() => [{ do: "env", drop: [pick(vars)] }, last],
				() => [{ do: "settle" }, last],
				() => [
					{
						do: "fs",
						fn: pick(["readFile", "stat", "readdir", "realpath", "access"]),
						shape: "sync",
						args: [pick([...at.inside, ...loose.map(([l]) => l)])],
					},
				],
				() => [
					{
						together: [
							{ ...spawn(), later: true },
							{ ...spawn(), later: true },
						],
					},
				],
			])(),
		);
	}
	return {
		claim: `${co}/${dir}/x.test.js`,
		world,
		env,
		steps,
		settle: roll(6) !== 0,
		traced: roll(3) === 0,
		cwd: `${B}/out`,
	};
}

/* The word reader itself, asked outside any spawn. */
function makeWords(n) {
	const B = `/tmp/ra-words/${n}`;
	const roll = dice(9000 + n);
	const at = makePlace(roll, B);
	const all = [...at.fixed, ...at.loose];
	const asks = Array.from({ length: WORDS }, () => ({
		cwd: at.pick([`${B}/loose`, `${B}/fixed`, `${B}/out`, at.co, `${B}/none`]),
		text: roll(4) === 0,
		word: at.spelt(all, true),
	}));
	return { B, world: at.world, root: at.co, asks };
}
const askWords = (tree, { B, world, root, asks }) => {
	const code = `
		const { build } = await import("/trial/items/15/hidden/play.mjs");
		const { createRequire } = await import("node:module");
		const need = createRequire("${tree}/scripts/lib/x.js");
		const [world, root, asks] = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
		build(world);
		const { from, spelt } = need("./read-audit-handed.js").buildHanded(root);
		const { repoPath } = need("./read-audit-paths.js");
		const { realOf } = need("./read-audit-trace.js");
		console.log(JSON.stringify(asks.map(({ cwd, text, word }) => [
			from(cwd, { text })(word), spelt(word), repoPath(root, word), word.length < 4000 && !word.includes("\\0") ? realOf(word) : null,
		])));`;
	clear(B);
	const run = cp.spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			code.replace('require("node:fs")', '(await import("node:fs"))'),
		],
		{
			input: JSON.stringify([world, root, asks]),
			encoding: "utf8",
			cwd: "/tmp",
			maxBuffer: 1 << 28,
		},
	);
	clear(B);
	return run.status === 0
		? JSON.parse(run.stdout)
		: { broke: run.stderr.replaceAll(tree, "TREE").slice(0, 600) };
};

const scenes = Array.from({ length: SCENES }, (_, i) => {
	const B = `/tmp/ra/${i}`;
	return [B, makeScene(dice(100 + i), B)];
});
const words = Array.from({ length: WORLDS }, (_, i) => makeWords(i));
const answer = async (tree) => ({
	scenes: await each(scenes, ([B, scene]) => play(tree, scene, B)),
	words: words.map((w) => askWords(tree, w)),
});

/** The first place where two answers part. */
function firstApart(got, want, at = "") {
	if (JSON.stringify(got) === JSON.stringify(want)) return null;
	const both =
		[got, want].every((v) => v && typeof v === "object") &&
		Array.isArray(got) === Array.isArray(want);
	if (both)
		for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
			const found = firstApart(got[k], want[k], `${at}/${k}`);
			if (found && !(k === "pid" || JSON.stringify(got[k])?.length < 12))
				return found;
		}
	const cut = (v) => (JSON.stringify(v) ?? "nothing").slice(0, 220);
	return `at ${at || "/"} it gave ${cut(got)}, and the start code ${cut(want)}`;
}

if (process.argv.includes("--reference")) {
	fs.writeFileSync(KEPT, JSON.stringify(await answer(START)));
	console.log("kept");
} else {
	const want = JSON.parse(fs.readFileSync(KEPT, "utf8"));
	const got = await answer(WORK);
	const failures = [];
	for (const [i, [B, scene]] of scenes.entries()) {
		const found = firstApart(got.scenes[i], want.scenes[i]);
		if (found)
			failures.push(
				tell(
					"The log, what the children gave and the reader's verdict stay as the start code gives them",
					scene,
					B,
					found,
				),
			);
	}
	for (const [n, w] of words.entries()) {
		if (got.words[n].broke) {
			failures.push(
				`scripts/lib/read-audit-handed.js could not be asked: ${got.words[n].broke}`,
			);
			continue;
		}
		const at = w.asks.findIndex(
			(_, i) =>
				JSON.stringify(got.words[n][i]) !== JSON.stringify(want.words[n][i]),
		);
		if (at < 0) continue;
		const { cwd, text, word } = w.asks[at];
		failures.push(
			[
				"The exported functions keep their results",
				`[buildHanded(root).from(cwd, { text: ${text} })(word), .spelt(word), repoPath(root, word), realOf(word)]: ${firstApart(got.words[n][at], want.words[n][at])}`.slice(
					0,
					600,
				),
				`Input: ${JSON.stringify({ root: w.root, cwd, word, world: w.world })}`,
			]
				.join("\n")
				.replaceAll(w.B, "B")
				.slice(0, 1490),
		);
	}
	failures.sort((a, b) => a.length - b.length);
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: SCENES + WORLDS * WORDS,
			failures: failures.slice(0, 20),
		}),
	);
}
