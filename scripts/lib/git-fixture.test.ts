// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCutOver } from "./cutover.js";
import {
	copyTemplate,
	defineKeyedTemplate,
	defineTemplate,
	isSkippedFromLeakScan,
	mkDirOutsideRepo,
	mkScratchDir,
	resolveScratchBase,
	scratchBase,
	setCutOver,
} from "./git-fixture.ts";

let root: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" });

const initRepo = (at: string) => {
	fs.mkdirSync(at, { recursive: true });
	git(at, "init", "-q", "-b", "main", ".");
	git(at, "config", "user.email", "test@example.com");
	git(at, "config", "user.name", "test");
	fs.writeFileSync(path.join(at, "a.md"), "a\n");
	git(at, "add", "a.md");
	git(at, "commit", "-qm", "init");
};

beforeEach(() => {
	root = mkScratchDir("git-fixture-test-");
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("a plain template", () => {
	const template = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
	});

	it("instantiates a working git repository", () => {
		const dest = path.join(root, "copy");
		template.instantiate(dest);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
		expect(fs.readFileSync(path.join(dest, "repo", "a.md"), "utf8")).toBe(
			"a\n",
		);
	});

	it("keeps a commit in the copy invisible to the template", () => {
		const first = path.join(root, "first");
		template.instantiate(first);
		fs.writeFileSync(path.join(first, "repo", "b.md"), "b\n");
		git(path.join(first, "repo"), "add", "b.md");
		git(path.join(first, "repo"), "commit", "-qm", "add b");

		const second = path.join(root, "second");
		template.instantiate(second);
		expect(fs.existsSync(path.join(second, "repo", "b.md"))).toBe(false);
		expect(
			git(path.join(second, "repo"), "log", "--oneline").trim().split("\n"),
		).toHaveLength(1);
	});
});

describe("a repo any test makes", () => {
	it("reports automatic maintenance and auto-gc off", () => {
		const repo = path.join(root, "repo");
		initRepo(repo);
		expect(git(repo, "config", "--get", "maintenance.auto").trim()).toBe(
			"false",
		);
		expect(git(repo, "config", "--get", "gc.auto").trim()).toBe("0");
	});
});

describe("setCutOver", () => {
	it("sets the state readCutOver reads, either way and twice over", () => {
		const repo = path.join(root, "repo");
		initRepo(repo);
		for (const cutOver of [false, false, true, true, false]) {
			setCutOver(repo, cutOver);
			expect(isCutOver(repo)).toBe(cutOver);
		}
	});
});

describe("a template counting its own builds", () => {
	let builds = 0;
	const counted = defineTemplate((dir) => {
		builds++;
		initRepo(path.join(dir, "repo"));
	});

	it("builds the template once across many instantiations", () => {
		for (let i = 0; i < 5; i++)
			counted.instantiate(path.join(root, `copy-${i}`));
		expect(builds).toBe(1);
	});
});

describe("a template carrying a worktree", () => {
	const template = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		git(
			path.join(dir, "repo"),
			"worktree",
			"add",
			"-q",
			"-b",
			"side",
			path.join(dir, "wt"),
		);
	});

	it("keeps a commit made in the copied worktree invisible to the template", () => {
		const first = path.join(root, "first");
		template.instantiate(first);
		fs.writeFileSync(path.join(first, "wt", "c.md"), "c\n");
		git(path.join(first, "wt"), "add", "c.md");
		git(path.join(first, "wt"), "commit", "-qm", "add c");

		const second = path.join(root, "second");
		template.instantiate(second);
		expect(fs.existsSync(path.join(second, "wt", "c.md"))).toBe(false);
		expect(
			git(path.join(second, "repo"), "log", "--all", "--oneline")
				.trim()
				.split("\n"),
		).toHaveLength(1);
		expect(
			git(path.join(second, "wt"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});
});

describe("the leak check", () => {
	const leftoverTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		fs.writeFileSync(
			path.join(dir, "leftover.json"),
			JSON.stringify({ root: dir }),
		);
	});

	const extraPathTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		fs.writeFileSync(
			path.join(dir, "arbiter-store.json"),
			JSON.stringify({ root: dir }),
		);
	});

	const ordinaryTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		fs.mkdirSync(path.join(dir, "repo", ".git", "objects", "aa"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(dir, "repo", ".git", "objects", "aa", "fake-object"),
			dir,
		);
		fs.appendFileSync(path.join(dir, "repo", ".git", "index"), dir);
	});

	it("throws naming the file when a template path survives relinking", () => {
		expect(() => leftoverTemplate.instantiate(path.join(root, "copy"))).toThrow(
			/leftover\.json/,
		);
	});

	it("relinks a caller-supplied extra path instead of leaking it", () => {
		const dest = path.join(root, "copy");
		expect(() =>
			extraPathTemplate.instantiate(dest, {
				extraPaths: ["arbiter-store.json"],
			}),
		).not.toThrow();
		const written = fs.readFileSync(
			path.join(dest, "arbiter-store.json"),
			"utf8",
		);
		expect(JSON.parse(written).root).toBe(dest);
	});

	const cloneTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "origin"));
		git(dir, "clone", "-q", path.join(dir, "origin"), "clone");
		git(path.join(dir, "clone"), "fetch", "-q", "origin");
	});

	it("relinks a clone's reflogs and FETCH_HEAD, which name the build's origin", () => {
		const dest = path.join(root, "copy");
		expect(() => cloneTemplate.instantiate(dest)).not.toThrow();
		const clone = path.join(dest, "clone", ".git");
		for (const file of [
			path.join("logs", "HEAD"),
			path.join("logs", "refs", "remotes", "origin", "HEAD"),
			"FETCH_HEAD",
		])
			expect(fs.readFileSync(path.join(clone, file), "utf8")).toContain(
				path.join(dest, "origin"),
			);
	});

	it("does not scan .git/objects or .git/index, so an ordinary copy never false-positives", () => {
		const dest = path.join(root, "copy");
		expect(() => ordinaryTemplate.instantiate(dest)).not.toThrow();
	});

	const textIndexTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		fs.writeFileSync(path.join(dir, "repo", ".git", "index"), dir);
	});

	const gitMarkerTemplate = defineTemplate((dir) => {
		initRepo(path.join(dir, "repo"));
		fs.writeFileSync(path.join(dir, "repo", ".git", "MANTA-TEST-MARKER"), dir);
	});

	it("does throw on a non-excluded .git/ file carrying the template path", () => {
		const dest = path.join(root, "copy");
		expect(() => gitMarkerTemplate.instantiate(dest)).toThrow(
			/MANTA-TEST-MARKER/,
		);
	});

	it("does not scan .git/index even when it carries no NUL byte", () => {
		const dest = path.join(root, "copy");
		expect(() => textIndexTemplate.instantiate(dest)).not.toThrow();
	});
});

describe("isSkippedFromLeakScan", () => {
	const rel = (...segments: string[]) => segments.join(path.sep);

	it("skips ordinary pack/loose object data", () => {
		expect(
			isSkippedFromLeakScan(rel("repo", ".git", "objects", "aa", "x")),
		).toBe(true);
	});

	it("does not skip objects/info/alternates, nor the path down to it", () => {
		expect(isSkippedFromLeakScan(rel("repo", ".git", "objects"))).toBe(false);
		expect(isSkippedFromLeakScan(rel("repo", ".git", "objects", "info"))).toBe(
			false,
		);
		expect(
			isSkippedFromLeakScan(
				rel("repo", ".git", "objects", "info", "alternates"),
			),
		).toBe(false);
	});

	it("skips .git/index", () => {
		expect(isSkippedFromLeakScan(rel("repo", ".git", "index"))).toBe(true);
	});

	it("skips nothing outside a .git directory", () => {
		expect(isSkippedFromLeakScan(rel("objects", "index"))).toBe(false);
	});
});

describe("outsideRepo", () => {
	let builtIn: string | undefined;
	const template = defineTemplate(
		(dir) => {
			builtIn = dir;
			fs.writeFileSync(path.join(dir, "a.md"), "a\n");
		},
		{ outsideRepo: true },
	);

	it("builds where git finds no enclosing repository, and copies the tree", () => {
		const outside = mkDirOutsideRepo("git-fixture-outside-");
		try {
			template.instantiate(path.join(outside, "copy"));
			expect(() => git(builtIn as string, "rev-parse", "--git-dir")).toThrow();
			expect(fs.readFileSync(path.join(outside, "copy", "a.md"), "utf8")).toBe(
				"a\n",
			);
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});
});

describe("leakCheck: first-only", () => {
	const leftoverFromStart = defineTemplate(
		(dir) => {
			initRepo(path.join(dir, "repo"));
			fs.writeFileSync(
				path.join(dir, "leftover.json"),
				JSON.stringify({ root: dir }),
			);
		},
		{ leakCheck: "first-only" },
	);

	it('still scans the first instantiation, same as "always" would', () => {
		expect(() =>
			leftoverFromStart.instantiate(path.join(root, "copy")),
		).toThrow(/leftover\.json/);
	});

	let templateDir: string | undefined;
	const template = defineTemplate(
		(dir) => {
			templateDir = dir;
			initRepo(path.join(dir, "repo"));
		},
		{ leakCheck: "first-only" },
	);

	it("trusts every later copy once the first scan has passed", () => {
		const first = path.join(root, "first");
		expect(() => template.instantiate(first)).not.toThrow();

		fs.writeFileSync(
			path.join(templateDir as string, "leftover.json"),
			JSON.stringify({ root: templateDir }),
		);

		const second = path.join(root, "second");
		expect(() => template.instantiate(second)).not.toThrow();
		expect(fs.existsSync(path.join(second, "leftover.json"))).toBe(true);
	});
});

describe("a named-variant template", () => {
	const template = defineTemplate({
		empty: (dir) => {
			fs.mkdirSync(dir, { recursive: true });
			git(dir, "init", "-q", "-b", "main", ".");
			git(dir, "config", "user.email", "test@example.com");
			git(dir, "config", "user.name", "test");
		},
		withCommit: (dir) => {
			initRepo(dir);
		},
	});

	it("returns the state each variant was built with", () => {
		const emptyDest = path.join(root, "empty");
		template.instantiate(emptyDest, "empty");
		expect(git(emptyDest, "log", "--oneline", "--all").trim()).toBe("");

		const committedDest = path.join(root, "with-commit");
		template.instantiate(committedDest, "withCommit");
		expect(
			git(committedDest, "log", "--oneline").trim().split("\n"),
		).toHaveLength(1);
	});

	it("throws on an undefined variant name", () => {
		expect(() => template.instantiate(path.join(root, "x"), "nope")).toThrow(
			/nope/,
		);
	});
});

describe("a keyed template", () => {
	const builds: string[] = [];
	const template = defineKeyedTemplate(({ tag }: { tag: string }) => (dir) => {
		builds.push(tag);
		initRepo(dir);
		git(dir, "tag", tag);
	});

	it("builds each distinct key once, on first use, and copies it after", () => {
		for (const [i, tag] of ["v1", "v2", "v1", "v2", "v1"].entries())
			template.instantiate(path.join(root, `copy-${i}`), { tag });
		expect(builds).toEqual(["v1", "v2"]);
		expect(git(path.join(root, "copy-2"), "tag").trim()).toBe("v1");
		expect(git(path.join(root, "copy-3"), "tag").trim()).toBe("v2");
	});
});

describe("a template whose build throws", () => {
	const broken = defineTemplate(() => {
		throw new Error("build failed");
	});
	const templateDirs = () =>
		fs
			.readdirSync(scratchBase())
			.filter((name) => name.startsWith("git-fixture-tpl-"));

	it("removes the directory it was building into", () => {
		const before = templateDirs();
		expect(() => broken.instantiate(path.join(root, "x"))).toThrow(
			"build failed",
		);
		expect(templateDirs()).toEqual(before);
	});
});

describe("the escape hatch", () => {
	let builds = 0;
	const template = defineTemplate((dir) => {
		builds++;
		initRepo(dir);
	});

	it("builds directly into the destination instead of copying", () => {
		vi.stubEnv("WFC_GIT_FIXTURE_DIRECT", "1");
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		template.instantiate(a);
		template.instantiate(b);
		expect(builds).toBe(2);
		expect(git(a, "rev-parse", "--is-inside-work-tree").trim()).toBe("true");
		expect(git(b, "rev-parse", "--is-inside-work-tree").trim()).toBe("true");
	});
});

describe("copyTemplate", () => {
	let templateDir: string;
	let rebuiltDirs: string[];

	const buildRebuilt = (): string => {
		const dir = mkScratchDir("git-fixture-copy-tpl-rebuilt-");
		rebuiltDirs.push(dir);
		initRepo(path.join(dir, "repo"));
		return dir;
	};

	beforeEach(() => {
		templateDir = mkScratchDir("git-fixture-copy-tpl-");
		initRepo(path.join(templateDir, "repo"));
		rebuiltDirs = [];
	});

	afterEach(() => {
		fs.rmSync(templateDir, { recursive: true, force: true });
		for (const dir of rebuiltDirs)
			fs.rmSync(dir, { recursive: true, force: true });
	});

	it("retries once after a partial copy, and finishes it", () => {
		const dest = path.join(root, "copy");
		let calls = 0;
		copyTemplate(templateDir, dest, (source, destination, opts) => {
			calls++;
			if (calls === 1) {
				fs.mkdirSync(path.join(destination as string, "repo"), {
					recursive: true,
				});
				throw new Error("ENOENT, simulated");
			}
			fs.cpSync(source, destination, opts);
		});
		expect(calls).toBe(2);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});

	it("keeps what the destination held before the call when it retries", () => {
		const dest = path.join(root, "copy");
		fs.mkdirSync(dest, { recursive: true });
		fs.writeFileSync(path.join(dest, "seeded.md"), "mine\n");
		fs.mkdirSync(path.join(dest, "repo"));
		fs.writeFileSync(path.join(dest, "repo", "seeded.md"), "mine too\n");
		let calls = 0;
		copyTemplate(templateDir, dest, (source, destination, opts) => {
			calls++;
			if (calls === 1) throw new Error("ENOENT, simulated");
			fs.cpSync(source, destination, opts);
		});
		expect(calls).toBe(2);
		expect(fs.readFileSync(path.join(dest, "seeded.md"), "utf8")).toBe(
			"mine\n",
		);
		expect(fs.readFileSync(path.join(dest, "repo", "seeded.md"), "utf8")).toBe(
			"mine too\n",
		);
	});

	it("rebuilds a vanished template before retrying, and copies from the new one", () => {
		const dest = path.join(root, "copy");
		let rebuilds = 0;
		let rebuilt = "";
		const source = copyTemplate(
			templateDir,
			dest,
			(from, to, opts) => {
				if (from === templateDir) {
					fs.rmSync(templateDir, { recursive: true, force: true });
					throw new Error("ENOENT, simulated");
				}
				fs.cpSync(from, to, opts);
			},
			() => {
				rebuilds++;
				rebuilt = buildRebuilt();
				return rebuilt;
			},
		);
		expect(rebuilds).toBe(1);
		expect(source).toBe(rebuilt);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});

	it("rebuilds when the template survives the check but the replay fails anyway", () => {
		const dest = path.join(root, "copy");
		let rebuilds = 0;
		let rebuilt = "";
		let calls = 0;
		const source = copyTemplate(
			templateDir,
			dest,
			(from, to, opts) => {
				calls++;
				if (from === templateDir) throw new Error("ENOENT, simulated");
				fs.cpSync(from, to, opts);
			},
			() => {
				rebuilds++;
				rebuilt = buildRebuilt();
				return rebuilt;
			},
		);
		expect(fs.existsSync(templateDir)).toBe(true);
		expect(calls).toBe(3);
		expect(rebuilds).toBe(1);
		expect(source).toBe(rebuilt);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});

	it("retries a failed copy from the rebuilt template once", () => {
		const dest = path.join(root, "copy");
		let rebuilt = "";
		let rebuiltCopies = 0;
		const source = copyTemplate(
			templateDir,
			dest,
			(from, to, opts) => {
				if (from === templateDir) {
					fs.rmSync(templateDir, { recursive: true, force: true });
					throw new Error("ENOENT, simulated");
				}
				rebuiltCopies++;
				if (rebuiltCopies === 1) throw new Error("ENOENT, simulated rebuilt");
				fs.cpSync(from, to, opts);
			},
			() => {
				rebuilt = buildRebuilt();
				return rebuilt;
			},
		);
		expect(rebuiltCopies).toBe(2);
		expect(source).toBe(rebuilt);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});

	it("throws the second copy error when the copy from the rebuilt template fails twice", () => {
		let rebuiltCopies = 0;
		expect(() =>
			copyTemplate(
				templateDir,
				path.join(root, "copy"),
				(from) => {
					if (from === templateDir) {
						fs.rmSync(templateDir, { recursive: true, force: true });
						throw new Error("ENOENT, simulated");
					}
					rebuiltCopies++;
					throw new Error("ENOENT, simulated rebuilt");
				},
				buildRebuilt,
			),
		).toThrow(/simulated rebuilt/);
		expect(rebuiltCopies).toBe(2);
	});

	it("does not rebuild when the template is still there", () => {
		const dest = path.join(root, "copy");
		let rebuilds = 0;
		let calls = 0;
		const source = copyTemplate(
			templateDir,
			dest,
			(from, to, opts) => {
				calls++;
				if (calls === 1) throw new Error("ENOENT, simulated");
				fs.cpSync(from, to, opts);
			},
			() => {
				rebuilds++;
				return templateDir;
			},
		);
		expect(rebuilds).toBe(0);
		expect(calls).toBe(2);
		expect(source).toBe(templateDir);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});

	it("does not retry a second time — a repeat failure still throws, with the error the copy raised", () => {
		expect(() =>
			copyTemplate(templateDir, path.join(root, "copy"), () => {
				throw new Error("ENOENT, simulated");
			}),
		).toThrow(/ENOENT, simulated/);
	});

	it("retries over a destination that already holds a full copy, real cpSync", () => {
		const dest = path.join(root, "copy");
		let calls = 0;
		copyTemplate(templateDir, dest, (source, destination, opts) => {
			calls++;
			fs.cpSync(source, destination, opts);
			if (calls === 1) throw new Error("simulated transient failure");
		});
		expect(calls).toBe(2);
		expect(
			git(path.join(dest, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});
});

describe("a template whose directory vanishes between instantiations", () => {
	const built: string[] = [];
	const template = defineTemplate((dir) => {
		built.push(dir);
		initRepo(path.join(dir, "repo"));
		fs.writeFileSync(path.join(dir, "marker.txt"), dir);
	});

	it("rebuilds the template rather than replaying against the missing path", () => {
		const a = path.join(root, "a");
		template.instantiate(a, { extraPaths: ["marker.txt"] });
		expect(built).toHaveLength(1);

		fs.rmSync(built[0], { recursive: true, force: true });

		const b = path.join(root, "b");
		expect(() =>
			template.instantiate(b, { extraPaths: ["marker.txt"] }),
		).not.toThrow();
		expect(built).toHaveLength(2);
		expect(built[1]).not.toBe(built[0]);
		expect(fs.readFileSync(path.join(b, "marker.txt"), "utf8")).toBe(b);
		expect(
			git(path.join(b, "repo"), "rev-parse", "--is-inside-work-tree").trim(),
		).toBe("true");
	});
});

describe("a template with objects/info/alternates set", () => {
	const template = defineTemplate((dir) => {
		initRepo(path.join(dir, "a"));
		initRepo(path.join(dir, "b"));
		fs.mkdirSync(path.join(dir, "b", ".git", "objects", "info"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(dir, "b", ".git", "objects", "info", "alternates"),
			`${path.join(dir, "a", ".git", "objects")}\n`,
		);
	});

	it("relinks objects/info/alternates instead of leaking the template path", () => {
		const dest = path.join(root, "copy");
		expect(() => template.instantiate(dest)).not.toThrow();
		const alternates = fs.readFileSync(
			path.join(dest, "b", ".git", "objects", "info", "alternates"),
			"utf8",
		);
		expect(alternates.trim()).toBe(path.join(dest, "a", ".git", "objects"));
		expect(
			git(path.join(dest, "b"), "log", "--oneline").trim().split("\n"),
		).toHaveLength(1);
	});
});

describe("the scratch base", () => {
	it("prefers the runner's own per-job temp where it is set", () => {
		expect(resolveScratchBase({ RUNNER_TEMP: "/w/_temp" }, "/repo")).toBe(
			path.join("/w/_temp", "wfc-fixtures"),
		);
	});

	it("falls back to the repo's sanctioned scratch directory off CI", () => {
		expect(resolveScratchBase({}, "/repo")).toBe(
			path.join("/repo", ".claude", "tmp", "git-fixture"),
		);
	});

	it("ignores a relative RUNNER_TEMP rather than joining onto it", () => {
		expect(resolveScratchBase({ RUNNER_TEMP: "_temp" }, "/repo")).toBe(
			path.join("/repo", ".claude", "tmp", "git-fixture"),
		);
	});

	it("exists, is absolute, and is its own realpath", () => {
		const base = scratchBase();
		expect(path.isAbsolute(base)).toBe(true);
		expect(fs.realpathSync(base)).toBe(base);
		expect(fs.statSync(base).isDirectory()).toBe(true);
	});

	it("is not os.tmpdir(), nor anywhere under it", () => {
		const tmp = fs.realpathSync(os.tmpdir());
		expect(scratchBase().startsWith(tmp + path.sep)).toBe(false);
		expect(scratchBase()).not.toBe(tmp);
	});

	it("recreates the base when something has removed it", () => {
		const base = path.join(root, "base");
		expect(fs.existsSync(mkScratchDir("scratch-base-first-", base))).toBe(true);
		fs.rmSync(base, { recursive: true, force: true });
		const dir = mkScratchDir("scratch-base-regrow-", base);
		expect(path.dirname(dir)).toBe(base);
		expect(fs.statSync(dir).isDirectory()).toBe(true);
	});

	it("mints under itself, keeping the prefix", () => {
		const dir = mkScratchDir("scratch-base-probe-");
		try {
			expect(path.dirname(dir)).toBe(scratchBase());
			expect(path.basename(dir).startsWith("scratch-base-probe-")).toBe(true);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("mkDirOutsideRepo", () => {
	it("mints on os.tmpdir(), with no .git anywhere above it", () => {
		const dir = mkDirOutsideRepo("outside-repo-probe-");
		try {
			expect(path.dirname(dir)).toBe(fs.realpathSync(os.tmpdir()));
			expect(path.basename(dir).startsWith("outside-repo-probe-")).toBe(true);
			for (let p = dir; path.dirname(p) !== p; p = path.dirname(p))
				expect(fs.existsSync(path.join(p, ".git"))).toBe(false);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a base that sits inside a repository, leaving nothing behind", () => {
		const base = fs.mkdtempSync(
			path.join(fs.realpathSync(os.tmpdir()), "outside-repo-inside-"),
		);
		try {
			git(base, "init", "-q");
			expect(() => mkDirOutsideRepo("probe-", base)).toThrow(
				/sits inside a repository/,
			);
			expect(fs.readdirSync(base)).toEqual([".git"]);
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});
});
