import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/* Builds a checkout, a home and many tool folders in `W`, and writes `plan.json`:
 * the environment a test process has, and the children it starts. Every
 * count and length is fixed; the seed picks names, order and values. The
 * counts are a guess at a busy developer's machine. // guess, #8587 */

const [, , W, seed] = process.argv;
const SPAWNS = 128;
const GIT_ENV = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_SYSTEM: "/dev/null",
};

let state = Number(seed) >>> 0;
const roll = (n) => {
	state = (state + 0x6d_2b_79_f5) >>> 0;
	let t = state;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) % n;
};
const shuffle = (items) => {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = roll(i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
};
const pick = (items) => items[roll(items.length)];
const letters = (n, from = "abcdefghijklmnopqrstuvwxyz") =>
	Array.from({ length: n }, () => from[roll(from.length)]).join("");
const hex = (n) => letters(n, "0123456789abcdef");
const at = (...parts) => path.join(W, ...parts);
const makeDir = (dir) => {
	fs.mkdirSync(dir, { recursive: true });
	return dir;
};
const write = (file, text) => {
	makeDir(path.dirname(file));
	fs.writeFileSync(file, text);
	return file;
};

const root = at("checkout");
const sources = Array.from({ length: 24 }, () =>
	write(
		path.join(root, "scripts", "lib", `${letters(9)}.js`),
		`module.exports = "${hex(200)}";\n`,
	),
);
write(path.join(root, "docs", "notes.md"), `${letters(400)}\n`);
write(path.join(root, "node_modules", ".bin", "tool"), "#!/bin/sh\n");
const child = write(
	path.join(root, "scripts", "child.js"),
	`const fs = require("node:fs");\nfor (const f of process.argv.slice(2)) fs.readFileSync(f);\n`,
);
const scratches = Array.from({ length: 6 }, () => {
	const dir = makeDir(at("scratch", `t-${letters(6)}`));
	for (let i = 0; i < 8; i++)
		write(path.join(dir, `${letters(7)}.txt`), hex(80));
	return dir;
});
for (const dir of [root, ...scratches.slice(0, 2)])
	execFileSync("git", ["init", "-q", dir], {
		env: { ...process.env, ...GIT_ENV },
	});
const stubs = makeDir(at("scratch", "stubs"));
fs.symlinkSync(root, at("scratch", "co-link"));

/** A tool's folder: a real one, one behind a link, or one that is not there. */
const tools = ["real", "real", "linked", "missing"].flatMap((kind) =>
	Array.from({ length: 16 }, () => {
		const tool = at("opt", letters(7), "versions");
		const version = `v${roll(9) + 1}.${roll(9) + 1}.${roll(9) + 1}`;
		if (kind === "missing") return path.join(tool, version);
		const real = makeDir(path.join(tool, version));
		for (const sub of ["bin", "lib", "man", "share"])
			makeDir(path.join(real, sub));
		if (kind === "real") return real;
		fs.symlinkSync(version, path.join(tool, "latest"));
		return path.join(tool, "latest");
	}),
);
const kinds = [0, 1, 2, 3].map((k) => tools.slice(k * 16, k * 16 + 16));
/* A real folder stands first in every list: the cost of reading the whole
 * list as one path turns on how deep its first folder goes. */
const list = (sub, each) => {
	const [first, ...rest] = shuffle(kinds[0]);
	const others = kinds.flatMap((some, k) =>
		shuffle(k ? some : rest).slice(0, k ? each : each - 1),
	);
	return [first, ...shuffle(others)].map((t) => path.join(t, sub));
};
const system = process.env.PATH.split(":").filter((d) => d.startsWith("/"));
const home = makeDir(at("home"));
const plain = Array.from({ length: 36 }, (_, i) => {
	const name = `${letters(6, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")}_${letters(8, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")}`;
	const value = [
		() => "1",
		() => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(12)}`,
		() => letters(6),
		() => path.join(pick(kinds[0]), "share", letters(8)),
		() => `https://${letters(8)}.example/${letters(6)}/${letters(6)}`,
		() => `${letters(5)} --${letters(6)}=${roll(9)} ${letters(7)}`,
	][i % 6]();
	return [name, value];
});
const colours = Array.from(
	{ length: 60 },
	() => `*.${letters(3)}=01;3${1 + roll(6)}`,
).join(":");
const env = {
	...Object.fromEntries(shuffle(plain)),
	HOME: home,
	LANG: "C.UTF-8",
	LS_COLORS: colours,
	TMPDIR: at("scratch"),
	XDG_CONFIG_HOME: path.join(home, ".config"),
	XDG_DATA_DIRS: list("share", 4).join(":"),
	MANPATH: list("man", 5).join(":"),
	PKG_CONFIG_PATH: list("lib/pkgconfig", 4).join(":"),
	PATH: [
		path.join(root, "node_modules", ".bin"),
		...list("bin", 8),
		...system,
	].join(":"),
	...GIT_ENV,
};

const word = () =>
	pick([letters(5), `--${letters(6)}`, `${letters(4)}.txt`, `-${letters(1)}`]);
const payload = () =>
	JSON.stringify({
		session_id: `${hex(8)}-${hex(12)}`,
		cwd: pick(scratches),
		tool_input: {
			command: `${letters(5)} ${pick(sources)}`,
			description: letters(40),
		},
	});
const cases = [
	...Array.from({ length: 6 }, () => () => ["true", [word(), word()]]),
	...Array.from({ length: 3 }, () => () => [
		"echo",
		[letters(12), word(), word()],
	]),
	() => ["cat", [pick(sources)]],
	() => ["cat", [], { input: payload() }],
	() => ["cat", [], { input: payload() }],
	() => ["ls", [pick(scratches)]],
	() => ["git", ["-C", scratches[roll(2)], "rev-parse", "--git-dir"]],
	() => ["git", ["--version"]],
	() => ["sh", ["-c", `: ${letters(8)}`], { cwd: root }],
];
const envs = [
	...Array.from({ length: 12 }, () => () => ({})),
	() => ({ HOME: pick(scratches) }),
	() => ({ [`${letters(5).toUpperCase()}_FILE`]: pick(sources) }),
	() => ({}),
	() => ({ PATH: `${stubs}:${env.PATH}` }),
];
const spawns = shuffle(
	Array.from({ length: SPAWNS }, (_, i) => {
		const [file, args, more = {}] = cases[i % cases.length]();
		return {
			file,
			args,
			cwd: i % 4 === 0 ? root : scratches[i % scratches.length],
			...more,
			set: envs[Math.floor(i / cases.length + i * 5) % envs.length](),
			async: i % 3 === 0,
		};
	}),
);
for (let i = 0; i < 2; i++)
	spawns[30 + i * 64] = {
		file: "node",
		args: [child, pick(sources), pick(sources)],
		cwd: root,
		set: {},
		async: false,
	};
fs.writeFileSync(
	at("plan.json"),
	JSON.stringify({ root, env, spawns, temp: at("scratch") }),
);
