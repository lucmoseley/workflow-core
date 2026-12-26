import fs from "node:fs";
import { dice } from "/trial/shared/dice.mjs";
import { SET } from "/trial/shared/set.mjs";
import { each, play, tell } from "./play.mjs";

/* One named test a limit of task.md. Every expected answer is written here by hand, not taken from the start code. */

const TREE = "/trial/work";
const roll = dice(15);
const letters = (n) =>
	Array.from({ length: n }, () => String.fromCharCode(97 + roll(26))).join("");
const pick = (list) => list[roll(list.length)];
const isScore = SET === "score";
const tests = [];
let made = 0;
/** `write` gets the scene's folder and fresh names, and gives the scene and what must hold. */
const hold = (limit, write) => {
	const base = `/tmp/ra-tests/${made++}`;
	const name = letters(5 + roll(4));
	const other = letters(4 + roll(4));
	const {
		steps,
		world = [],
		check,
		...scene
	} = write({
		B: base,
		co: `${base}/co`,
		name,
		other,
		VAR: `${letters(4)}_${letters(4)}`.toUpperCase(),
	});
	tests.push({
		limit,
		base,
		check,
		scene: {
			claim: `${base}/co/scripts/x.test.js`,
			world: [
				["dir", `${base}/co/scripts`],
				["file", `${base}/co/docs/${name}.md`, "a\n"],
				["dir", `${base}/out`],
				["dir", `${base}/home`],
				...world,
			],
			steps,
			...scene,
		},
	});
};

const run = (file, args = [], more = {}) => ({
	do: "spawn",
	file,
	args,
	...more,
});
const outside = (fn, ...args) => ({ do: "outside", fn, args });
const childrenOf = (got) => got.logs.main.filter((e) => e.k === "child");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The paths each spawn was handed by one way: a variable's name, `arg`, `stdin`, `repo`. */
const handed = (got, by) =>
	childrenOf(got).map((e) =>
		(e.hands ?? []).filter((h) => (h.name ?? h.by) === by).flatMap((h) => h.p),
	);
const wants = (what, got, want) => {
	if (same(got, want)) return null;
	const at =
		Array.isArray(got) && got.length === want.length
			? got.findIndex((g, i) => !same(g, want[i]))
			: -1;
	return at < 0
		? `${what}: ${JSON.stringify(got)}, and it should be ${JSON.stringify(want)}`
		: `${what}, number ${at + 1} of ${got.length}: ${JSON.stringify(got[at])}, and it should be ${JSON.stringify(want[at])}`;
};

/* The process itself changes a link that a settled variable names. */
const OWN =
	"A link the audited process itself makes, moves or removes with `fs` is seen at the next spawn, also where a settled variable names it";
const ownChanges = {
	symlink: ({ B, co, name }) => ({
		args: [`${co}/docs`, `${B}/out/${name}`],
		before: [],
		after: ["docs"],
	}),
	rename: ({ B, co, name, other }) => ({
		world: [["link", `${B}/out/${other}`, `${co}/docs`]],
		args: [`${B}/out/${other}`, `${B}/out/${name}`],
		before: [],
		after: ["docs"],
	}),
	unlink: ({ B, co, name }) => ({
		world: [["link", `${B}/out/${name}`, `${co}/docs`]],
		args: [`${B}/out/${name}`],
		before: ["docs"],
		after: [],
	}),
	rm: ({ B, co, name }) => ({
		world: [["link", `${B}/out/${name}`, `${co}/scripts`]],
		args: [`${B}/out/${name}`, { force: true }],
		before: ["scripts"],
		after: [],
	}),
	rmdir: ({ B, co, name, other }) => ({
		world: [
			["dir", `${co}/docs/${other}`],
			["link", `${B}/out/${name}`, `${co}/docs/${other}`],
		],
		args: [`${co}/docs/${other}`],
		before: [`docs/${other}`],
		after: [],
	}),
	cp: ({ B, co, name, other }) => ({
		world: [["link", `${B}/out/${other}/in`, `${co}/docs`]],
		args: [`${B}/out/${other}`, `${B}/out/${name}`, { recursive: true }],
		named: `${B}/out/${name}/in`,
		before: [],
		after: ["docs"],
	}),
};
const shapes = ["sync", "callback", "promise"];
/* Every function in both sets, each by other shapes: a Latin square, so that a set's share misses no function. */
for (const [f, [fn, build]] of Object.entries(ownChanges).entries())
	for (const [s, shape] of shapes.entries()) {
		if (((f + s) % 3 === 0) === isScore) continue;
		hold(OWN, (at) => {
			const { world, args, before, after, named } = build(at);
			const link = named ?? `${at.B}/out/${at.name}`;
			const listed = roll(2) ? `${at.B}/out/none:${link}` : link;
			const spawn = run("true", [], {
				cwd: `${at.B}/out`,
				later: roll(2) === 1,
			});
			return {
				world,
				env: { [at.VAR]: listed },
				steps: [spawn, { do: "fs", fn, shape, args }, spawn],
				check: (got) =>
					wants(`what ${at.VAR} handed the two children`, handed(got, at.VAR), [
						before,
						after,
					]),
			};
		});
	}

/* Another process changes a link that something else than a settled variable's absolute path names. */
const OTHERS =
	"A link another process makes, moves or removes is seen at the next spawn where an argument, the input, the folder, the program, a relative path or a variable off its settled value names it";
const ways = {
	"an argument": ({ link }) => ({ by: "arg", spawn: { args: [link] } }),
	"an option's value": ({ link }) => ({
		by: "arg",
		spawn: { args: ["-v", `--${letters(4)}=${link}`] },
	}),
	"a relative argument": ({ name }) => ({
		by: "arg",
		spawn: { args: [`./${name}`] },
	}),
	"a bare name glued to an option": ({ name }) => ({
		by: "arg",
		spawn: { args: [`-I${name}`] },
	}),
	"the sync input": ({ link }) => ({
		by: "stdin",
		spawn: { file: "cat", input: `{"file":"${link}"}` },
	}),
	"a variable only this spawn has": ({ link }) => ({
		by: "ONCE",
		spawn: { set: { ONCE: link } },
	}),
	"a variable off its settled value": ({ link, B }) => ({
		by: "MOVED",
		env: { MOVED: `${B}/out/none` },
		spawn: { set: { MOVED: `${B}/out/none:${link}` } },
	}),
	"a relative path in a settled variable": ({ name }) => ({
		by: "STILL",
		env: { STILL: `../out/${name}` },
		spawn: {},
	}),
	"a bare name in a settled variable": ({ name }) => ({
		by: "STILL",
		env: { STILL: name },
		spawn: {},
	}),
	"an argument that a settled variable names too": ({ link }) => ({
		by: "arg",
		env: { STILL: link },
		spawn: { args: [link] },
	}),
	"a variable of this spawn that a settled one names too": ({ link }) => ({
		by: "ONCE",
		env: { STILL: link },
		spawn: { set: { ONCE: link } },
	}),
};
for (const [i, [way, build]] of Object.entries(ways).entries())
	for (const appears of [(i % 2 === 0) === isScore])
		hold(`${OTHERS} (${way})`, (at) => {
			const link = `${at.B}/out/${at.name}`;
			const { by, env, spawn } = build({ ...at, link });
			const one = {
				...run("true", [], {
					cwd: `${at.B}/out`,
					later: i % 3 === 0 && !spawn.input,
				}),
				...spawn,
			};
			const make = outside("symlink", `${at.co}/docs`, link);
			const steps = appears
				? [one, make, one]
				: [make, one, outside("unlink", link), one];
			return {
				env,
				steps,
				check: (got) =>
					wants(
						"what the two children were handed that way",
						handed(got, by),
						appears ? [[], ["docs"]] : [["docs"], []],
					),
			};
		});
hold(`${OTHERS} (the folder it stands in)`, ({ B, co, name }) => {
	const link = `${B}/out/${name}`;
	const one = run("true", [], { cwd: link, later: isScore });
	return {
		world: [["link", link, `${B}/home`]],
		steps: [
			one,
			outside("unlink", link),
			outside("symlink", `${co}/docs`, link),
			one,
		],
		check: (got) =>
			wants(
				"the folders the two children stood in",
				childrenOf(got).map((e) => e.cwd),
				[`${B}/home`, `${co}/docs`],
			),
	};
});
hold(`${OTHERS} (input written to a running child)`, ({ B, co, name }) => {
	const link = `${B}/out/${name}`;
	const file = letters(3);
	const text = `${letters(4)} ${link}/${file} `;
	return {
		steps: [
			run("cat", [], {
				cwd: B,
				later: true,
				writes: [
					{ text, bytes: isScore },
					{ step: outside("symlink", `${co}/docs`, link) },
					{ text, bytes: isScore },
				],
			}),
		],
		check: (got) =>
			wants(
				"whether each piped record names the file in the checkout",
				got.logs.main
					.filter((e) => e.k === "piped")
					.map((e) => e.p.includes(`docs/${file}`)),
				[true],
			),
	};
});
hold(
	`${OTHERS} (a link changed between the settling and the first spawn)`,
	({ B, co, name, VAR }) => ({
		env: { [VAR]: `${B}/out/${name}` },
		steps: [
			outside("symlink", isScore ? `${co}/docs` : co, `${B}/out/${name}`),
			run("true"),
		],
		check: (got) =>
			wants(`what ${VAR} handed the child`, handed(got, VAR), [
				[isScore ? "docs" : "."],
			]),
	}),
);

const STANDS =
	"A file or folder added to or removed from the child's folder is seen where a word is its name or ends in it";
for (const [i, [by, isGlued]] of [
	["arg", false],
	["arg", true],
	["variable", false],
	["variable", true],
].entries())
	hold(STANDS, ({ co, other, VAR }) => {
		const isFolder = (i % 2 === 0) === isScore;
		const appears = i < 2 === isScore;
		const at = `${co}/${other}`;
		const word = `${isGlued ? `-${pick(["I", "L", "o"])}` : ""}${other}`;
		const does = (fn, ...args) =>
			i % 3 === 0
				? { do: "fs", fn, args, shape: "sync" }
				: outside(fn, ...args);
		const make = isFolder ? does("mkdir", at) : does("writeFile", at, "a\n");
		const one = run("true", by === "arg" ? [word] : [], { cwd: co });
		return {
			env: by === "arg" ? {} : { [VAR]: word },
			steps: appears
				? [one, make, one]
				: [make, one, does(isFolder ? "rmdir" : "unlink", at), one],
			check: (got) =>
				wants(
					`what the ${by} handed the two children`,
					handed(got, by === "arg" ? "arg" : VAR),
					appears ? [[], [other]] : [[other], []],
				),
		};
	});

const VALUES =
	"A variable changed, added or taken away between two spawns is weighed as it then is, and `standing` says whether it holds its settled value";
hold(VALUES, ({ B, co, name, VAR }) => {
	const at = (p) => (isScore ? `${co}/${p}` : `${letters(3)}=${co}/${p}`);
	const values = [at("docs"), at("scripts"), `${B}/out`, at("docs")];
	const file = `docs/${name}.md`;
	return {
		env: { [VAR]: values[0] },
		steps: [
			run("true"),
			run("true", [], { set: { [VAR]: values[1] } }),
			run("true", [], { drop: [VAR] }),
			{ do: "env", set: { [VAR]: at(file) } },
			run("true"),
			{ do: "settle" },
			run("true"),
			{ do: "env", set: { [VAR]: values[2] } },
			run("true"),
			{ do: "env", set: { [VAR]: values[3] } },
			run("true", [], { later: true }),
		],
		check: (got) =>
			wants(
				`what ${VAR} handed each child, and whether it stood`,
				childrenOf(got).map((e) =>
					(e.hands ?? [])
						.filter((h) => h.name === VAR)
						.map((h) => [h.standing, h.p]),
				),
				[
					[[true, ["docs"]]],
					[[false, ["scripts"]]],
					[],
					[[false, [file]]],
					[[true, [file]]],
					[],
					[[false, ["docs"]]],
				],
			),
	};
});
hold(VALUES, ({ B, co, VAR }) => {
	const Path = `/usr/bin:/bin:${B}/out`;
	const spawn = (set) => run("tar", ["--version"], { set, later: isScore });
	return {
		env: { PATH: `${process.env.PATH}`, [VAR]: co },
		steps: [
			spawn({}),
			spawn({ PATH: Path }),
			spawn({ TAR_OPTIONS: "-v" }),
			spawn({}),
		],
		check: (got) =>
			wants(
				"the steering variables each child's record names",
				childrenOf(got).map((e) => e.steered ?? []),
				[[], ["PATH"], ["TAR_OPTIONS"], []],
			),
	};
});

const FOLDER =
	"The same relative path is read against each child's own folder, also when only the folder changed since the last spawn";
hold(FOLDER, ({ B, co, name, other, VAR }) => {
	const word = isScore ? name : `../${other}/${name}`;
	const spawn = (cwd) =>
		run("true", [isScore ? `-I${name}` : word], { cwd: `${B}/${cwd}` });
	return {
		env: { [VAR]: word },
		world: [
			["dir", `${B}/one/${other}`],
			["dir", `${B}/two/${other}`],
			[
				"link",
				`${B}/one/${isScore ? `${other}/` : `${other}/`}${name}`,
				`${co}/docs`,
			],
			["link", `${B}/two/${other}/${name}`, `${co}/scripts`],
		],
		steps: [
			spawn(`one/${other}`),
			spawn(`two/${other}`),
			spawn("out"),
			{ do: "chdir", to: `${B}/one/${other}` },
			run("true", [word]),
			{ do: "chdir", to: `${B}/two/${other}` },
			run("true", [word], { later: true }),
		],
		check: (got) => {
			const want = [["docs"], ["scripts"], [], ["docs"], ["scripts"]];
			return (
				wants(`what ${VAR} handed each child`, handed(got, VAR), want) ??
				wants("what the argument handed each child", handed(got, "arg"), want)
			);
		},
	};
});

const PROGRAM =
	"The program that a name runs is looked up at each spawn: a file added to a PATH folder, taken away, or made runnable or not, by any process, is seen";
hold(PROGRAM, ({ B, name, other }) => {
	const [first, last] = [`${B}/out/${other}`, `${B}/home/bin`];
	const text = "#!/bin/sh\nexit 0\n";
	const change = (fn, ...args) =>
		isScore ? outside(fn, ...args) : { do: "fs", fn, args };
	const one = run(name, [], { later: isScore });
	return {
		env: { PATH: `${first}:${last}:/usr/bin:/bin` },
		world: [
			["dir", first],
			["program", `${last}/${name}`, text],
		],
		steps: [
			one,
			change("writeFile", `${first}/${name}`, text, { mode: 0o755 }),
			one,
			change("chmod", `${first}/${name}`, 0o644),
			one,
			change("chmod", `${first}/${name}`, 0o755),
			change("unlink", `${last}/${name}`),
			one,
			change("unlink", `${first}/${name}`),
			one,
		],
		check: (got) =>
			wants(
				"the file found for each child",
				childrenOf(got).map((e) => e.bin[0] ?? null),
				[last, first, last, first, null].map((d) => d && `${d}/${name}`),
			),
	};
});

const SEES =
	"A child gets the same arguments, folder, input and environment as without the audit's changes, and its output, exit code and signal come back the same";
hold(SEES, ({ B, name, other, VAR }) => {
	const only = { PATH: "/usr/bin:/bin", [VAR]: `${name}  ${other}`, EMPTY: "" };
	const code = 3 + roll(90);
	return {
		steps: [
			run("env", [], { only }),
			run("env", [], { only, later: true }),
			run(
				"sh",
				["-c", `cat; pwd; echo "$1|$2" >&2; exit ${code}`, "sh", name, ""],
				{
					input: `${other}\n`,
					cwd: `${B}/out`,
				},
			),
			run("sleep", ["30"], {
				later: true,
				kill: isScore ? "SIGTERM" : "SIGKILL",
			}),
			run(`no-${name}`),
			run(`no-${name}`, [], { later: true }),
		],
		check: (got) => {
			const env = `${Object.entries(only)
				.map(([k, v]) => `${k}=${v}`)
				.join("\n")}\n`;
			const plain = { status: 0, signal: null, stdout: env, stderr: "" };
			const gone = got.gave.slice(4).map((g) => g.error);
			return (
				wants("what `env` printed and how it ended", got.gave.slice(0, 2), [
					plain,
					plain,
				]) ??
				wants("the shell's end", got.gave[2], {
					status: code,
					signal: null,
					stdout: `${other}\n${B}/out\n`,
					stderr: `${name}|\n`,
				}) ??
				wants(
					"the signal",
					got.gave[3].signal,
					isScore ? "SIGTERM" : "SIGKILL",
				) ??
				wants("the error of a program that is not there", gone, [
					"ENOENT",
					"ENOENT",
				])
			);
		},
	};
});
hold(SEES, ({ B, name }) => {
	const only = { PATH: "/usr/bin:/bin", HOME: `${B}/home`, Q: name };
	const args = ["-c", "alias.v=!env", "v"];
	return {
		steps: [run("git", args, { only, cwd: `${B}/out`, later: isScore })],
		check: (got) => {
			const seen = got.gave[0].stdout
				.split("\n")
				.filter((l) => /TRACE2_EVENT=|WFC|^Q=/.test(l));
			return wants("the variables a git child's own child had", seen.sort(), [
				"GIT_TRACE2_EVENT=LOG/main.main.1.git-events",
				`Q=${name}`,
			]);
		},
	};
});

const RECORDS =
	"Every spawn, sync or not, leaves its record, in the order the spawns were made, with its program, arguments, folder, what handed it a path, and whether it carries the audit on";
hold(RECORDS, ({ B, co, name, other }) => {
	const doc = `${co}/docs/${name}.md`;
	return {
		world: [
			[
				"file",
				`${co}/scripts/child.js`,
				`require("node:fs").readFileSync(${JSON.stringify(doc)});\n`,
			],
			["repo", `${B}/out/${other}`],
		],
		steps: [
			run("echo", [other], { cwd: `${B}/out` }),
			run("echo", [other], { cwd: `${B}/out`, later: true }),
			run("node", [`${co}/scripts/child.js`]),
			run("node", ["-e", "0"], { only: { PATH: process.env.PATH } }),
			run("git", ["-C", `${B}/out/${other}`, "status"], { later: isScore }),
			run("git", ["status"], { cwd: `${co}/docs` }),
			run(`no-${name}`, [doc]),
			run("cat", [doc], { later: true }),
			{ do: "worker" },
			run("cat", [], { input: doc, cwd: B }),
		],
		check: (got) => {
			const brief = childrenOf(got).map((e) =>
				[
					e.file,
					e.args.length,
					e.cwd,
					e.audited ? "audited" : "",
					e.events ? "events" : "",
					...(e.hands ?? []).map((h) => `${h.by}:${h.p}`),
				].join(" "),
			);
			const file = `docs/${name}.md`;
			return (
				wants("the children's records, in short", brief, [
					`echo 1 ${B}/out audited `,
					`echo 1 ${B}/out audited `,
					`node 1 ${B} audited `,
					`node 2 ${B}  `,
					`git 3 ${B} audited events`,
					`git 1 ${co}/docs audited events repo:.`,
					`no-${name} 1 ${B} audited  arg:${file}`,
					`cat 1 ${B} audited  arg:${file}`,
					`cat 0 ${B} audited  stdin:${file}`,
				]) ??
				wants(
					"the kinds of record after the spawns",
					got.logs.main.slice(-2).map((e) => e.k),
					["worker", "child"],
				) ??
				wants(
					"what the Node child read of the checkout",
					(got.logs["main.2"] ?? [])
						.filter((e) => e.k === "probe")
						.map((e) => e.p)
						.includes(file),
					true,
				)
			);
		},
	};
});

const DOUBTS =
	"A fault in the audit still marks the log and never reaches the code it watches, and the reader still doubts what it doubted";
hold(DOUBTS, ({ B, name }) => ({
	world: [["dir", `${B}/out/${name}`]],
	steps: [
		run("true"),
		{ do: "chdir", to: `${B}/out/${name}` },
		outside("rmdir", `${B}/out/${name}`),
		run("true", [], { cwd: isScore ? undefined : `${B}/out` }),
		run("true"),
	],
	check: (got) =>
		wants(
			"whether the log is marked",
			got.logs.main.some((e) => e.k === "fault"),
			true,
		),
}));
hold(DOUBTS, ({ co, name }) => {
	const doc = `docs/${name}.md`;
	return {
		cwd: isScore ? undefined : co,
		steps: [run("cat", [`${co}/${doc}`])],
		check: (got) =>
			/no tracer followed|was handed|ran in the checkout/.test(
				got.audits[0]?.[1]?.doubt ?? "",
			)
				? null
				: `the reader gave ${JSON.stringify(got.audits)}, and it should doubt the untraced cat`,
	};
});

const NESTED =
	"A Node child under the audit knows the settled environment, and weighs its own spawns by it";
hold(NESTED, ({ B, co, name, VAR }) => {
	const link = `${B}/out/${name}`;
	const inner = run("true", [], { cwd: `${B}/out` });
	return {
		env: { [VAR]: link },
		world: [["link", link, `${co}/docs`]],
		nested: [
			inner,
			{
				do: "fs",
				fn: "unlink",
				shape: isScore ? "promise" : "sync",
				args: [link],
			},
			inner,
			{ ...inner, set: { [VAR]: `${co}/scripts` } },
		],
		steps: [
			run(
				"node",
				[
					"/trial/items/15/hidden/scene.mjs",
					`${B}/scene.json`,
					"",
					"",
					"nested",
				],
				{
					cwd: B,
				},
			),
		],
		check: (got) =>
			wants(
				`what ${VAR} handed the grandchildren, and whether it stood`,
				(got.logs["main.0"] ?? [])
					.filter((e) => e.k === "child")
					.map((e) => (e.hands ?? []).map((h) => [h.standing, h.p])),
				[[[true, ["docs"]]], [], [[false, ["scripts"]]]],
			),
	};
});

const READS =
	"Every read of the checkout through `fs` leaves the same record as before";
hold(READS, ({ B, co, name, other }) => {
	const doc = `${co}/docs/${name}.md`;
	const shape = isScore ? "promise" : "sync";
	return {
		world: [["link", `${B}/out/${other}`, `${co}/docs`]],
		steps: [
			{ do: "fs", fn: "readFile", shape, args: [doc] },
			{ do: "fs", fn: "stat", shape, args: [`${B}/out/${other}/gone`] },
			{ do: "fs", fn: "readdir", shape, args: [`${co}/docs`] },
			{ do: "fs", fn: "readdir", shape, args: [co, { recursive: true }] },
			{ do: "fs", fn: "mkdtemp", shape, args: [`${co}/docs/t-`] },
		],
		check: (got) =>
			wants(
				"the kinds, paths and states recorded",
				got.logs.main
					.filter((e) => ["probe", "list", "tree", "minted"].includes(e.k))
					.map((e) => [e.k, e.p.replace(/t-.*/, "t-"), e.s ?? ""].join(" ")),
				[
					`probe docs/${name}.md file`,
					"probe docs/gone absent",
					"list docs ",
					"tree . ",
					"minted docs/t- ",
				],
			),
	};
});

const KEPT =
	"Nothing is stored on disk for a later process: the audit's folder holds only its logs, and the temporary folder nothing new";
hold(KEPT, ({ B, co, VAR }) => ({
	env: { [VAR]: `${co}:${B}/out:${B}/none` },
	steps: Array.from({ length: isScore ? 4 : 6 }, (_, i) =>
		run("true", [`${i}`], { later: i % 2 === 0 }),
	),
	check: (got) => wants("the other files left", got.left, []),
}));

const failures = [];
const outcomes = await each(tests, async (t) => {
	const got = await play(TREE, t.scene, t.base);
	return got.broke ?? t.check(got);
});
for (const [i, found] of outcomes.entries())
	if (found)
		failures.push(tell(tests[i].limit, tests[i].scene, tests[i].base, found));

/* The exported names, by module. */
const exported = {
	"read-audit.js": ["install", "readAudits", "remove"],
	"read-audit-handed.js": ["buildHanded"],
	"read-audit-trace.js": ["buildTraceArgv", "realOf"],
	"read-audit-paths.js": [
		"parseStanding",
		"buildGuardTest",
		"isNode",
		"pairValue",
		"readRealTmpdir",
		"repoPath",
		"toPosix",
	],
};
const { createRequire } = await import("node:module");
const require = createRequire(import.meta.url);
for (const [file, names] of Object.entries(exported)) {
	const has = require(`${TREE}/scripts/lib/${file}`);
	const gone = names.filter((n) => typeof has[n] !== "function");
	if (gone.length > 0)
		failures.push(
			`The exported functions keep their names\nscripts/lib/${file} no longer exports ${gone.join(", ")}`,
		);
}
fs.rmSync("/tmp/ra-tests", { recursive: true, force: true });
console.log(
	JSON.stringify({
		pass: failures.length === 0,
		cases: tests.length + Object.keys(exported).length,
		failures,
	}),
);
