// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { attestationOf } from "./test-pass-marker.js";
import {
	buildCertificate,
	buildFullScope,
	dirs,
	setUpMarkerSandboxes,
} from "./test-pass-marker-testkit.ts";

setUpMarkerSandboxes();

describe("certificates composed across sessions (#811, #789)", () => {
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();

	const rooted = defineTemplate((dir) => {
		git(dir, "init", "-q", "-b", "main");
		git(dir, "config", "user.email", "t@example.com");
		git(dir, "config", "user.name", "T");
		for (const f of [
			"a.js",
			"a.test.ts",
			"b.js",
			"b.test.ts",
			"other.txt",
			"package.json",
		])
			fs.writeFileSync(path.join(dir, f), `${f} v0\n`);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "root");
		git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
	});

	function repo() {
		const dir = rooted.instantiate(
			fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "compose-"))),
		);
		dirs.push(dir);
		return { dir, root: git(dir, "rev-parse", "HEAD") };
	}

	function treeWith(dir: string, base: string, files: Record<string, string>) {
		const env = {
			...process.env,
			GIT_INDEX_FILE: path.join(dir, ".git", "compose-index"),
		};
		const indexGit = (args: string[], input?: string) =>
			execFileSync("git", args, { cwd: dir, encoding: "utf8", env, input })
				.toString()
				.trim();
		indexGit(["read-tree", base]);
		for (const [f, body] of Object.entries(files))
			indexGit([
				"update-index",
				"--add",
				"--cacheinfo",
				`100644,${indexGit(["hash-object", "-w", "--stdin"], body)},${f}`,
			]);
		return indexGit(["write-tree"]);
	}

	const commit = (dir: string, files: Record<string, string>, msg: string) => {
		for (const [f, body] of Object.entries(files))
			fs.writeFileSync(path.join(dir, f), body);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", msg);
		return git(dir, "rev-parse", "HEAD");
	};

	const run = (
		dir: string,
		root: string,
		files: Record<string, string>,
		{ closure, at }: { closure: string[]; at: string },
	) =>
		buildCertificate({
			sha: root,
			at,
			treeAtEnd: treeWith(dir, root, files),
			scope: buildFullScope({ modulesRun: 2, changed: root, admissible: true }),
			closure,
			changedPaths: Object.keys(files),
			base: root,
		});

	const aEdit = { "a.js": "a.js v1\n" };
	const bEdit = { "b.js": "b.js v1\n" };

	function twoSessions() {
		const { dir, root } = repo();
		const a = run(dir, root, aEdit, {
			closure: ["a.js", "a.test.ts", "package.json"],
			at: "A",
		});
		const b = run(dir, root, bEdit, {
			closure: ["b.js", "b.test.ts", "package.json"],
			at: "B",
		});
		const c1 = commit(dir, aEdit, "A's edit");
		const c2 = commit(dir, bEdit, "B's edit");
		return { dir, root, a, b, c1, c2 };
	}

	const vitest = (r: ReturnType<typeof attestationOf>) => {
		if (!r.judged) throw new Error(r.why);
		return r.suites.find((s) => s.suite === "vitest");
	};

	it("attests a two-commit range with two sessions' certificates neither of which attests it alone", () => {
		const { dir, a, b, c2 } = twoSessions();
		expect(vitest(attestationOf(c2, [a], { root: dir }))?.attested).toBe(false);
		expect(vitest(attestationOf(c2, [b], { root: dir }))?.attested).toBe(false);
		const r = attestationOf(c2, [a, b], { root: dir });
		expect(r.judged && r.range.sort()).toEqual(["a.js", "b.js"]);
		const v = vitest(r);
		expect(v?.attested).toBe(true);
		expect(v?.attested && v.members.map((m) => m.marker.at).sort()).toEqual([
			"A",
			"B",
		]);
	});

	it("judges only the paths `within` names, so one session's certificate attests its own part of the range (#1218)", () => {
		const { dir, a, c2 } = twoSessions();
		const r = attestationOf(c2, [a], { root: dir, within: ["a.js"] });
		expect(r.judged && r.range).toEqual(["a.js"]);
		const v = vitest(r);
		expect(v?.attested && v.members.map((m) => m.marker.at)).toEqual(["A"]);
		expect(
			vitest(attestationOf(c2, [a], { root: dir, within: ["b.js"] }))?.attested,
		).toBe(false);
	});

	it("names every tree-matched member in the note", () => {
		const { dir, a, b, c2 } = twoSessions();
		const v = vitest(attestationOf(c2, [a, b], { root: dir }));
		const note = (v?.attested && v.note) || "";
		expect(note).toContain("from run at A");
		expect(note).toContain("from run at B");
		expect(note).toContain("a content match, not a sha match");
	});

	it("voids a member whose closure a neighbour's later commit changed, naming what it no longer attests", () => {
		const { dir, root, a, b, c2 } = twoSessions();
		const edit = { "a.test.ts": "a.test.ts v1\n" };
		const n = buildCertificate({
			sha: c2,
			at: "N",
			treeAtEnd: treeWith(dir, c2, edit),
			scope: buildFullScope({ modulesRun: 1, changed: root, admissible: true }),
			closure: ["a.test.ts", "package.json"],
			changedPaths: ["a.test.ts"],
			base: root,
		});
		const c3 = commit(dir, edit, "neighbour edits A's test");
		const v = vitest(attestationOf(c3, [a, b, n], { root: dir }));
		expect(v).toEqual({
			suite: "vitest",
			attested: false,
			unattested: [{ path: "a.js" }],
		});
	});

	it("leaves a hand commit no member selected for unattested", () => {
		const { dir, a, b } = twoSessions();
		const c3 = commit(dir, { "other.txt": "by hand\n" }, "hand commit");
		expect(vitest(attestationOf(c3, [a, b], { root: dir }))).toEqual({
			suite: "vitest",
			attested: false,
			unattested: [{ path: "other.txt" }],
		});
	});

	it("lets one full-run member attest every path in the range", () => {
		const { dir, a, b, c1 } = twoSessions();
		const c3 = commit(dir, { "other.txt": "by hand\n" }, "hand commit");
		const full = buildCertificate({
			sha: c1,
			at: "F",
			treeAtEnd: git(dir, "rev-parse", `${c3}^{tree}`),
			closure: "*",
		});
		const v = vitest(attestationOf(c3, [a, b, full], { root: dir }));
		expect(v?.attested && v.members.map((m) => m.marker.at)).toEqual(["F"]);
		expect(v?.attested && v.note).toContain("closure: the whole tree");
	});

	it("never counts a run too narrow to attest", () => {
		const { dir, root, b, c2 } = twoSessions();
		const handTyped = {
			...run(dir, root, aEdit, { closure: ["a.js", "a.test.ts"], at: "A" }),
			scope: buildFullScope({ modulesRun: 1, fileFilters: ["a.test.ts"] }),
		};
		expect(
			vitest(attestationOf(c2, [handTyped, b], { root: dir }))?.attested,
		).toBe(false);
	});

	it("answers each suite for itself: a vitest certificate never attests a pytest gap", () => {
		const { dir, root } = repo();
		const edit = { "pipe.py": "x = 1\n" };
		const v = run(dir, root, edit, {
			closure: ["pipe.py", "package.json"],
			at: "V",
		});
		const c1 = commit(dir, edit, "python edit");
		const r = attestationOf(c1, [v], { root: dir });
		expect(r.judged && r.suites.map((s) => [s.suite, s.attested])).toEqual([
			["vitest", true],
			["pytest", false],
		]);
		const py = r.judged && r.suites.find((s) => s.suite === "pytest");
		expect(py && !py.attested && py.unattested).toEqual([{ path: "pipe.py" }]);
		const pyCertificate = buildCertificate({
			sha: c1,
			suite: "pytest",
			at: "P",
		});
		const both = attestationOf(c1, [v, pyCertificate], { root: dir });
		expect(both.judged && both.suites.every((s) => s.attested)).toBe(true);
	});

	describe("the range", () => {
		it("runs from the merge-base with origin/main, never from origin/main's own tip", () => {
			const { dir, root, b, c2 } = twoSessions();
			git(dir, "checkout", "-q", "-b", "upstream", root);
			const ahead = commit(dir, { "other.txt": "upstream only\n" }, "upstream");
			git(dir, "update-ref", "refs/remotes/origin/main", ahead);
			git(dir, "checkout", "-q", "main");
			const r = attestationOf(c2, [b], { root: dir });
			expect(r.judged && r.base).toBe(root);
			expect(r.judged && r.range.sort()).toEqual(["a.js", "b.js"]);
			expect(vitest(r)).toEqual({
				suite: "vitest",
				attested: false,
				unattested: [{ path: "a.js" }],
			});
		});

		it("runs from the merge-base with origin/main, never a queue ref (#4458)", () => {
			const { dir, root, b, c2 } = twoSessions();
			git(dir, "update-ref", "refs/remotes/origin/queue/s1", c2);
			git(dir, "update-ref", "refs/remotes/origin/main", root);
			const r = attestationOf(c2, [b], { root: dir });
			expect(r.judged && r.base).toBe(root);
			expect(vitest(r)).toEqual({
				suite: "vitest",
				attested: false,
				unattested: [{ path: "a.js" }],
			});
		});

		it("judges nothing where git cannot name the range", () => {
			const { dir, a, b, c2 } = twoSessions();
			git(dir, "update-ref", "-d", "refs/remotes/origin/main");
			const r = attestationOf(c2, [a, b], { root: dir });
			expect(r.judged).toBe(false);
			expect(!r.judged && r.why).toContain("origin/main");
			const none = attestationOf(c2, [a, b], { root: null });
			expect(!none.judged && none.why).toContain("no git repository");
		});

		function reconciled(resolved?: string) {
			const { dir, root } = repo();
			const a = run(dir, root, aEdit, {
				closure: ["a.js", "a.test.ts", "package.json"],
				at: "A",
			});
			const c1 = commit(dir, aEdit, "A's edit");
			const full = buildCertificate({
				sha: c1,
				at: "F",
				treeAtEnd: git(dir, "rev-parse", `${c1}^{tree}`),
				closure: "*",
			});
			git(dir, "checkout", "-q", "-b", "upstream", root);
			const landed = commit(
				dir,
				{
					"a.test.ts": "a.test.ts v1\n",
					...(resolved ? { "a.js": "a.js upstream\n" } : {}),
				},
				"a main commit",
			);
			git(dir, "update-ref", "refs/remotes/origin/main", landed);
			git(dir, "checkout", "-q", "main");
			if (resolved) {
				expect(() => git(dir, "merge", "-q", "upstream")).toThrow();
				fs.writeFileSync(path.join(dir, "a.js"), resolved);
				git(dir, "add", "a.js");
				git(dir, "commit", "-q", "--no-edit");
			} else git(dir, "merge", "-q", "--no-edit", "upstream");
			return { dir, a, full, c1, merge: git(dir, "rev-parse", "HEAD") };
		}

		it("lets a narrowed or full certificate hold over a clean merge of origin/main (#2517)", () => {
			const { dir, a, full, merge } = reconciled();
			for (const m of [a, full]) {
				const r = attestationOf(merge, [m], { root: dir });
				expect(r.judged && r.range).toEqual(["a.js"]);
				expect(vitest(r)?.attested).toBe(true);
			}
		});

		it("voids a certificate over a merge whose conflict was resolved by hand (#2517)", () => {
			const { dir, a, full, merge } = reconciled("a.js resolved\n");
			for (const m of [a, full])
				expect(vitest(attestationOf(merge, [m], { root: dir }))).toEqual({
					suite: "vitest",
					attested: false,
					unattested: [{ path: "a.js" }],
				});
		});

		it("attests an empty range only where some member still holds", () => {
			const { dir, b, c2 } = twoSessions();
			git(dir, "update-ref", "refs/remotes/origin/main", c2);
			expect(vitest(attestationOf(c2, [], { root: dir }))).toEqual({
				suite: "vitest",
				attested: false,
				unattested: [],
				why: `no vitest certificate holds at ${c2.slice(0, 12)}`,
			});
			expect(vitest(attestationOf(c2, [b], { root: dir }))?.attested).toBe(
				true,
			);
		});

		it("refuses a stale certificate over an empty range, naming no path (#2517)", () => {
			const { dir, root, c2 } = twoSessions();
			git(dir, "update-ref", "refs/remotes/origin/main", c2);
			const stale = run(dir, root, aEdit, {
				closure: ["a.js", "b.js", "package.json"],
				at: "V",
			});
			expect(vitest(attestationOf(c2, [stale], { root: dir }))).toEqual({
				suite: "vitest",
				attested: false,
				unattested: [],
				why: `no vitest certificate holds at ${c2.slice(0, 12)}`,
			});
		});
	});
});
