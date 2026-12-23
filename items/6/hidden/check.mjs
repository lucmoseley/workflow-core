// Hidden check for item 6: after each of a chain of edits, the map the version writes with its
// cache warm must be, byte for byte, the one the start code writes from nothing.
//   node check.mjs [--reference]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REFERENCE = "/trial/reference/maps.json";
const MAP = "docs/test-read-edges.json";
const TARGET = "/tmp/target";
const at = (f) => path.join(TARGET, f);
const read = (f) => fs.readFileSync(at(f), "utf8");
const write = (f, s) => fs.writeFileSync(at(f), s);
const swap = (f, a, b) => {
	const was = read(f);
	if (!was.includes(a)) throw new Error(`${f} does not hold ${a}`);
	write(f, was.replaceAll(a, b));
};
const git = (...a) =>
	execFileSync(
		"git",
		[
			"-C",
			TARGET,
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@localhost",
			"-c",
			"core.hooksPath=/dev/null",
			...a,
		],
		{ stdio: "pipe" },
	);

const held = {};
const NEW_TEST = `import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { WHERE } from "./trial-paths.js";

it("reads three files", () => {
	fs.readFileSync(path.join(__dirname, "..", "docs", "environment.md"), "utf8");
	fs.readFileSync(path.join(__dirname, "..", WHERE), "utf8");
	expect(fs.readFileSync("package.json", "utf8")).toContain("name");
});
`;
const STEPS = {
	"nothing changed": null,
	"a comment at the end of a shared library": () => {
		held.git = read("scripts/lib/git.js");
		write("scripts/lib/git.js", `${held.git}\n// a line more\n`);
	},
	"a new test that reads through another file's path": () => {
		write(
			"scripts/trial-paths.js",
			'const WHERE = "docs/code-standards.md";\nmodule.exports = { WHERE };\n',
		);
		write("scripts/trial-one.test.ts", NEW_TEST);
		git("add", "-A");
	},
	"that path's value changed": () =>
		swap("scripts/trial-paths.js", "code-standards", "doc-map"),
	"the same length and the same file times": () => {
		const { atime, mtime } = fs.statSync(at("scripts/trial-paths.js"));
		swap("scripts/trial-paths.js", "docs/doc-map.md", 'ruff.toml" || "');
		fs.utimesSync(at("scripts/trial-paths.js"), atime, mtime);
	},
	"the shared library put back": () => write("scripts/lib/git.js", held.git),
	"a shared library that loads one more": () =>
		write(
			"scripts/lib/cli-args.js",
			`${read("scripts/lib/cli-args.js")}\nrequire("../trial-paths.js");\n`,
		),
	"the new test moved, its old name gone": () => {
		fs.mkdirSync(at("scripts/lib"), { recursive: true });
		fs.renameSync(
			at("scripts/trial-one.test.ts"),
			at("scripts/lib/trial-two.test.ts"),
		);
		swap(
			"scripts/lib/trial-two.test.ts",
			'"./trial-paths.js"',
			'"../trial-paths.js"',
		);
		git("add", "-A");
	},
	"a file the new test reads gone": () => {
		fs.rmSync(at("docs/environment.md"));
		git("add", "-A");
		git("commit", "-q", "--no-verify", "-m", "one gone");
	},
	"the loaded file gone": () => {
		fs.rmSync(at("scripts/trial-paths.js"));
		git("add", "-A");
	},
	"all put back": () => git("reset", "-q", "--hard", held.first),
};

function freshTarget() {
	fs.rmSync(TARGET, { recursive: true, force: true });
	fs.mkdirSync(TARGET);
	for (const name of fs.readdirSync("/trial/start"))
		if (name === "node_modules")
			fs.symlinkSync("/trial/start/node_modules", at(name));
		else execFileSync("cp", ["-a", `/trial/start/${name}`, at(name)]);
	fs.appendFileSync(at(".git/info/exclude"), "\nnode_modules\n");
	git("add", "-A");
	git("commit", "-q", "--no-verify", "--allow-empty", "-m", "before");
	held.first = git("rev-parse", "HEAD").toString().trim();
}

function render(tree) {
	const run = spawnSync(
		"node",
		[`${tree}/scripts/generate-test-read-edges.js`],
		{ cwd: TARGET, encoding: "utf8", maxBuffer: 1 << 28 },
	);
	return `exit ${run.status}\n${fs.existsSync(at(MAP)) ? read(MAP) : run.stderr.slice(-2000)}`;
}

/** Everything a render could have kept: the two generated folders git holds and the user's cache. */
function forget(was) {
	for (const f of fs.readdirSync(at(".git")))
		if (!was.has(f)) fs.rmSync(at(`.git/${f}`), { recursive: true });
	fs.rmSync(path.join(process.env.HOME, ".cache"), {
		recursive: true,
		force: true,
	});
}

freshTarget();
const cold = process.argv.includes("--reference");
const bare = new Set([
	...fs.readdirSync(at(".git")),
	"ORIG_HEAD",
	"index",
	"COMMIT_EDITMSG",
]);
const maps = {};
for (const [name, step] of Object.entries(STEPS)) {
	step?.();
	if (cold) forget(bare);
	fs.rmSync(at(MAP), { force: true });
	maps[name] = render(cold ? "/trial/start" : "/trial/work");
	if (cold)
		console.log(
			`${name}: ${maps[name].slice(0, 6)}, ${maps[name].length} bytes`,
		);
}
if (cold) {
	fs.writeFileSync(REFERENCE, JSON.stringify(maps));
	console.log(`${new Set(Object.values(maps)).size} different maps`);
} else {
	const failures = [];
	for (const [name, want] of Object.entries(
		JSON.parse(fs.readFileSync(REFERENCE, "utf8")),
	)) {
		if (maps[name] === want) continue;
		const [a, b] = [want.split("\n"), maps[name].split("\n")];
		const i = a.findIndex((l, k) => l !== b[k]);
		failures.push(
			`after ${name}: line ${i + 1} is ${(b[i] ?? "missing").trim().slice(0, 160)}, not ${(a[i] ?? "").trim().slice(0, 160)}`,
		);
	}
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: Object.keys(maps).length,
			failures,
		}),
	);
}
