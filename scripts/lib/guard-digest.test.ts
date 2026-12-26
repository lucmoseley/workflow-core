// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import {
	buildDiskView,
	digestIn,
	digestOf,
	isHashCandidate,
} from "./guard-digest.js";
import { IMPLICIT_MANIFEST } from "./registry-anchors-file.js";

const scratch = mkScratchDir("guard-digest-");
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const noHooks = path.join(scratch, "no-hooks");
fs.mkdirSync(noHooks);

let n = 0;
const fresh = (name: string) => path.join(scratch, `${name}-${n++}`);

const git = (dir: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });

function writeTree(root: string, files: Record<string, string>) {
	for (const [rel, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), text);
	}
}

function plainTree(files: Record<string, string>) {
	const root = fresh("plain");
	writeTree(root, files);
	return root;
}

function committed(files: Record<string, string>) {
	const root = fresh("repo");
	initGitRepo(root, noHooks);
	writeTree(root, files);
	git(root, "add", "-A");
	git(root, "commit", "-q", "--allow-empty", "-m", "fixture");
	return root;
}

function worktreeOf(root: string) {
	const other = fresh("wt");
	git(root, "worktree", "add", "-q", "--detach", other);
	return other;
}

const sorted = (s: Set<string>) => [...s].sort();

describe("a guard's closure, read on disk in a plain directory", () => {
	it("hashes its dependencies in sorted order, whatever order it names them in", () => {
		const files = {
			"scripts/g.js": 'require("./lib/b.js");\nrequire("./lib/a.js");\n',
			"scripts/lib/a.js": "1\n",
			"scripts/lib/b.js": "2\n",
		};
		const sha = (...parts: string[]) => {
			const h = createHash("sha256");
			for (const p of parts) h.update(p);
			return h.digest("hex").slice(0, 16);
		};
		const want = sha(
			files["scripts/g.js"],
			`\0scripts/lib/a.js\0${sha(files["scripts/lib/a.js"])}`,
			`\0scripts/lib/b.js\0${sha(files["scripts/lib/b.js"])}`,
		);

		expect(digestOf(plainTree(files), "scripts/g.js").digest).toBe(want);
	});
	it("moves on an edit to an .mts lib it requires (#6266)", () => {
		const tree = (lib: string) =>
			plainTree({
				"scripts/g.js": 'require("./lib/a.mts");\n',
				"scripts/lib/a.mts": lib,
			});
		expect(digestOf(tree("1\n"), "scripts/g.js").digest).not.toBe(
			digestOf(tree("2\n"), "scripts/g.js").digest,
		);
	});

	it("holds on an edit to a JSON data file a lib requires, and moves on one to the lib (#6280)", () => {
		const lib = 'module.exports = require("./list.json");\n';
		const tree = (list: string, a = lib) =>
			plainTree({
				"scripts/g.js": 'require("./lib/a.js");\n',
				"scripts/lib/a.js": a,
				"scripts/lib/list.json": list,
			});
		const d = digestOf(tree('[".a-"]\n'), "scripts/g.js");
		expect(d.hashed.has("scripts/lib/list.json")).toBe(false);
		expect(digestOf(tree('[".a-", ".b-"]\n'), "scripts/g.js").digest).toBe(
			d.digest,
		);
		expect(
			digestOf(tree('[".a-"]\n', `${lib}// edited\n`), "scripts/g.js").digest,
		).not.toBe(d.digest);
	});

	it("moves on an edit to a lib an .mts guard imports (#6266)", () => {
		const tree = (lib: string) =>
			plainTree({
				"scripts/g.mts": 'import { a } from "./lib/a.mts";\n',
				"scripts/lib/a.mts": lib,
			});
		expect(digestOf(tree("1\n"), "scripts/g.mts").digest).not.toBe(
			digestOf(tree("2\n"), "scripts/g.mts").digest,
		);
	});

	it("hashes a cycle once, and still moves on an edit inside it", () => {
		const files = {
			"scripts/g.js": 'require("./lib/a.js");\n',
			"scripts/lib/a.js": 'require("./b.js");\n',
			"scripts/lib/b.js": 'require("./a.js");\n',
		};
		const root = plainTree(files);
		const before = digestOf(root, "scripts/g.js");
		const edited = plainTree({
			...files,
			"scripts/lib/b.js": 'require("./a.js");\n// edited\n',
		});

		expect(before.digest).not.toBeNull();
		expect(sorted(before.hashed)).toEqual([
			"scripts/g.js",
			"scripts/lib/a.js",
			"scripts/lib/b.js",
		]);
		expect(digestOf(edited, "scripts/g.js").digest).not.toBe(before.digest);
	});

	it("hashes a dependency not on disk as absent and reports it", () => {
		const root = plainTree({ "scripts/g.js": 'require("./lib/gone.js");\n' });
		const d = digestOf(root, "scripts/g.js");

		expect(d.digest).not.toBeNull();
		expect(sorted(d.absent)).toEqual(["scripts/lib/gone.js"]);
		expect(d.hashed.has("scripts/lib/gone.js")).toBe(true);
	});

	it("hashes nothing for a program it runs that is not in the tree, but keeps it an input (#4890)", () => {
		const guard = '#!/bin/bash\ntmp="$(mktemp -d)"\nbash "$tmp/inj.sh"\n';
		const d = digestOf(plainTree({ "scripts/g.sh": guard }), "scripts/g.sh");

		expect(d.digest).toBe(
			createHash("sha256").update(guard).digest("hex").slice(0, 16),
		);
		expect(sorted(d.absent)).toEqual(["scripts/inj.sh"]);
		expect(d.hashed.has("scripts/inj.sh")).toBe(true);
	});

	it("moves when only a dispatch manifest row changes (#3124)", () => {
		const manifest = (tools: string) =>
			`${JSON.stringify({
				PreToolUse: [
					{ name: "x", core: "x.js", tools, failure: "open", tree: "host" },
				],
			})}\n`;
		const buildFiles = (tools: string) => ({
			"scripts/guard-dispatch.js": 'require("./lib/guard-dispatch.js");\n',
			"scripts/lib/guard-dispatch.js": "module.exports = 1;\n",
			"scripts/lib/guard-cores.json": manifest(tools),
			"scripts/lib/x.js": "module.exports = 1;\n",
		});
		const bash = digestOf(
			plainTree(buildFiles("Bash")),
			"scripts/guard-dispatch.js",
		);
		const write = digestOf(
			plainTree(buildFiles("Write")),
			"scripts/guard-dispatch.js",
		);

		expect(sorted(bash.hashed)).toEqual([
			"scripts/guard-dispatch.js",
			"scripts/lib/guard-cores.json",
			"scripts/lib/guard-dispatch.js",
			"scripts/lib/x.js",
		]);
		expect(write.digest).not.toBe(bash.digest);
	});

	it("moves when only the script's implicit-behaviour row changes, and not on another's (#5489)", () => {
		const tree = (rows: Record<string, Record<string, string>>) =>
			plainTree({
				"scripts/post-write.sh": "exit 0\n",
				".claude/implicit-behaviours.json": `${JSON.stringify(rows)}\n`,
			});
		const row = {
			IMPLICIT: "formats the file.",
			JUSTIFIED: "convenience — x.",
		};
		const other = { "scripts/other.sh": row };
		const base = digestOf(
			tree({ "scripts/post-write.sh": row, ...other }),
			"scripts/post-write.sh",
		);
		const edited = digestOf(
			tree({
				"scripts/post-write.sh": { ...row, JUSTIFIED: "fail-safe — x." },
				...other,
			}),
			"scripts/post-write.sh",
		);
		const reordered = digestOf(
			tree({
				"scripts/post-write.sh": {
					JUSTIFIED: row.JUSTIFIED,
					IMPLICIT: row.IMPLICIT,
				},
			}),
			"scripts/post-write.sh",
		);
		const unrowed = digestOf(tree(other), "scripts/post-write.sh");

		expect(sorted(base.hashed)).toEqual([
			".claude/implicit-behaviours.json",
			"scripts/post-write.sh",
		]);
		expect(edited.digest).not.toBe(base.digest);
		expect(reordered.digest).toBe(base.digest);
		expect(sorted(unrowed.hashed)).toEqual(["scripts/post-write.sh"]);
		expect(unrowed.digest).not.toBe(base.digest);
	});

	it("digests with no row where the implicit-behaviours manifest will not read (#6326)", () => {
		const root = plainTree({ "scripts/post-write.sh": "exit 0\n" });
		const unrowed = digestOf(root, "scripts/post-write.sh");
		fs.mkdirSync(path.join(root, ".claude/implicit-behaviours.json"), {
			recursive: true,
		});
		const unreadable = digestOf(root, "scripts/post-write.sh");
		expect(unreadable.digest).toBe(unrowed.digest);
	});
});

describe("a gate stack's digest stops at the gates it runs (#4456)", () => {
	const header = (runs: string) =>
		[
			"#!/usr/bin/env sh",
			"# IMPLICIT:  runs every gate below and refuses the commit on a red.",
			runs,
			"",
		].join("\n");
	const declared =
		"# RUNS:      gates — scripts/named.js joins them; each is judged by its own row.";
	const stack = (runs: string, extra: Record<string, string> = {}) =>
		plainTree({
			".husky/pre-commit": `${header(runs)}. "\${ROOT:-.}"/scripts/lib/gate.sh\nnode "\${ROOT:-.}"/scripts/check-valid.js || exit "$?"\n`,
			"scripts/lib/gate.sh": "gate() { :; }\n",
			"scripts/check-valid.js": 'require("./lib/valid-lib.js");\n',
			"scripts/lib/valid-lib.js": "module.exports = 1;\n",
			"scripts/named.js": 'require("./lib/named-lib.js");\n',
			"scripts/lib/named-lib.js": "module.exports = 1;\n",
			...extra,
		});
	const of = (root: string) => digestOf(root, ".husky/pre-commit");

	it("hashes what it sources and the files its header names, not what it runs", () => {
		expect(sorted(of(stack(declared)).hashed)).toEqual([
			".husky/pre-commit",
			"scripts/lib/gate.sh",
			"scripts/named.js",
		]);
	});

	it("moves on a named file's bytes, not on that file's libraries or a gate's", () => {
		const base = of(stack(declared)).digest;

		expect(
			of(stack(declared, { "scripts/lib/valid-lib.js": "2\n" })).digest,
		).toBe(base);
		expect(
			of(stack(declared, { "scripts/lib/named-lib.js": "2\n" })).digest,
		).toBe(base);
		expect(
			of(stack(declared, { "scripts/named.js": "// edited\n" })).digest,
		).not.toBe(base);
	});

	it("still follows the gates of a stack that declares nothing", () => {
		expect(sorted(of(stack("#")).hashed)).toEqual([
			".husky/pre-commit",
			"scripts/check-valid.js",
			"scripts/lib/gate.sh",
			"scripts/lib/valid-lib.js",
		]);
	});
});

describe("a guard's closure in a git checkout: the index's members, the disk's bytes (#4508)", () => {
	const shadows = [
		".husky/lib/gate.sh",
		".husky/scripts/check-valid.js",
		"scripts/lib/absent.js",
		"scripts/not-yet.js",
	];
	const rows = [".husky/pre-commit", "scripts/check-valid.js"];
	const files = {
		".husky/pre-commit": [
			"#!/usr/bin/env sh",
			"# IMPLICIT:  runs every gate below and refuses the commit on a red.",
			"# RUNS:      gates — scripts/not-yet.js joins them later.",
			"#",
			'. "$ROOT"/scripts/lib/gate.sh',
			'node "$ROOT"/scripts/check-valid.js || exit "$?"',
			"",
		].join("\n"),
		"scripts/lib/gate.sh": "gate() { :; }\n",
		"scripts/check-valid.js": 'require("./lib/absent.js");\n',
		".gitignore": ".husky/lib/\n",
	};
	const plant = (tree: string) =>
		writeTree(tree, Object.fromEntries(shadows.map((p) => [p, "planted\n"])));
	const digests = (tree: string) =>
		Object.fromEntries(rows.map((g) => [g, digestOf(tree, g).digest]));

	it("gives every row one digest in two worktrees, one carrying untracked and ignored shadows", () => {
		const root = committed(files);
		const other = worktreeOf(root);
		plant(other);
		const clean = digests(root);

		expect(Object.values(clean).every((d) => d !== null)).toBe(true);
		expect(digests(other)).toEqual(clean);
		expect(sorted(digestOf(other, "scripts/check-valid.js").absent)).toEqual([
			"scripts/lib/absent.js",
		]);
	});

	it("takes a shadow into the closure once it is in the index", () => {
		const root = committed(files);
		const clean = digests(root);
		const other = worktreeOf(root);
		writeTree(other, { "scripts/lib/absent.js": "1\n" });
		git(other, "add", "scripts/lib/absent.js");
		const staged = digestOf(other, "scripts/check-valid.js");

		expect(staged.digest).not.toBe(clean["scripts/check-valid.js"]);
		expect(staged.absent.size).toBe(0);
	});

	it("hashes a tracked dependency's unstaged bytes", () => {
		const lib = {
			"scripts/g.js": 'require("./lib/a.js");\n',
			"scripts/lib/a.js": "1\n",
		};
		const root = committed(lib);
		const clean = digestOf(root, "scripts/g.js").digest;
		const other = worktreeOf(root);
		writeTree(other, { "scripts/lib/a.js": "2\n" });

		expect(digestOf(other, "scripts/g.js").digest).not.toBe(clean);
	});

	it("moves on a staged removal of a program it runs, which stays an input (#4890)", () => {
		const root = committed({
			"scripts/g.sh":
				'#!/bin/bash\nhere="$(dirname "$0")"\nnode "$here/x.js"\n',
			"scripts/x.js": "1\n",
		});
		const clean = digestOf(root, "scripts/g.sh").digest;
		const other = worktreeOf(root);
		git(other, "rm", "-q", "scripts/x.js");
		const removed = digestOf(other, "scripts/g.sh");

		expect(removed.digest).not.toBe(clean);
		expect(sorted(removed.absent)).toEqual(["scripts/x.js"]);
	});

	it("gives a guard outside the index no digest, whatever lies on disk (#4517)", () => {
		const root = committed({});
		writeTree(root, { "scripts/g.js": "1\n" });
		const d = digestOf(root, "scripts/g.js");

		expect(d.digest).toBeNull();
		expect(sorted(d.hashed)).toEqual(["scripts/g.js"]);
		expect(d.absent.size).toBe(0);
	});
});

describe("one view shared by several guards", () => {
	it("gives each guard the digest a view of its own gives, whatever was read before it", () => {
		const root = committed({
			"scripts/a.js": 'require("./lib/x.js");\n',
			"scripts/b.sh": '. "$here/lib/s.sh"\nnode "$here/a.js"\n',
			"scripts/c.js": 'require("./lib/y.js");\n',
			"scripts/lib/s.sh": "s() { :; }\n",
			"scripts/lib/x.js": 'require("./y.js");\n',
			"scripts/lib/y.js": 'require("./x.js"); require("./gone.js");\n',
			".husky/pre-commit":
				'# RUNS:      gates — scripts/a.js\n. "$ROOT"/scripts/lib/s.sh\nnode "$ROOT"/scripts/a.js\n',
		});
		const guards = [
			"scripts/a.js",
			"scripts/b.sh",
			"scripts/c.js",
			".husky/pre-commit",
			"scripts/lib/s.sh",
			"scripts/none.js",
		];
		const alone = guards.map((g) => digestOf(root, g));

		const view = buildDiskView(root);
		expect(guards.map((g) => digestIn(view, g))).toEqual(alone);
		const back = buildDiskView(root);
		expect(guards.toReversed().map((g) => digestIn(back, g))).toEqual(
			alone.toReversed(),
		);
	});

	it("leaves digestOf reading an edit made since its last call", () => {
		const root = plainTree({
			"scripts/g.js": 'require("./lib/a.js");\n',
			"scripts/lib/a.js": "1\n",
		});
		const before = digestOf(root, "scripts/g.js").digest;
		writeTree(root, { "scripts/lib/a.js": "2\n" });

		expect(digestOf(root, "scripts/g.js").digest).not.toBe(before);
	});
});

describe("the hash-candidate gate against this repo's anchored guards (#6362)", () => {
	it("admits every path an anchored guard's digest hashes in this repo", () => {
		const root = path.resolve(import.meta.dirname, "../..");
		const anchors: Record<string, string> = JSON.parse(
			fs.readFileSync(
				path.join(root, ".claude/guard-registry-anchors.json"),
				"utf8",
			),
		);
		const missed = Object.keys(anchors).flatMap((g) =>
			[...digestOf(root, g).hashed]
				.filter((p) => p !== IMPLICIT_MANIFEST && !isHashCandidate(anchors, p))
				.map((p) => `${g} hashes ${p}`),
		);
		expect(missed).toEqual([]);
	});
});
