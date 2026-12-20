// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callCost } from "./call-cost-harness.js";
import {
	bareRepoTemplate,
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
	trioTemplate,
} from "./git-fixture.ts";
import { readGitDirs } from "./host-root.js";
import { keptSpawn } from "./kept-spawn.js";

const SEAM = path.join(__dirname, "host-root.js");

const template = defineTemplate(trioTemplate());
const bareRepo = defineTemplate(bareRepoTemplate);
const submoduleShaped = defineTemplate((root) => {
	fs.mkdirSync(path.join(root, "modules"));
	spawnSync("git", [
		"init",
		"-q",
		`--separate-git-dir=${path.join(root, "modules", "sub")}`,
		path.join(root, "tree"),
	]);
});

describe("the host seam", () => {
	let dir: string;
	let at: { shared: string; elsewhere: string; wt: string };

	beforeEach(() => {
		dir = mkScratchDir("host-root-");
		template.instantiate(dir);
		at = {
			shared: fs.realpathSync(path.join(dir, "shared")),
			elsewhere: fs.realpathSync(path.join(dir, "elsewhere")),
			wt: fs.realpathSync(path.join(dir, "wt")),
		};
		fs.writeFileSync(path.join(at.wt, "a.md"), "worktree\n");
	});

	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const spawnThrough = (
		expr: string,
		cwd: string,
		projectDir: string | undefined,
	) => {
		const { CLAUDE_PROJECT_DIR: _, ...env } = process.env;
		return keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require("fs").readFileSync(require("path").join(${expr}, "a.md"), "utf8"))`,
			],
			{
				cwd,
				encoding: "utf8",
				env: projectDir ? { ...env, CLAUDE_PROJECT_DIR: projectDir } : env,
			},
		);
	};
	const readThrough = (
		expr: string,
		cwd: string,
		projectDir: string | undefined,
	) => {
		const r = spawnThrough(expr, cwd, projectDir);
		expect(r.stderr).toBe("");
		return r.stdout;
	};
	const readFrom = (cwd: string, projectDir: string | undefined) =>
		readThrough(
			`require(${JSON.stringify(SEAM)}).worktreeRoot()`,
			cwd,
			projectDir,
		);

	it("reads a linked worktree's own file when CLAUDE_PROJECT_DIR names the shared tree (#2940)", () => {
		expect(readFrom(at.wt, at.shared)).toBe("worktree\n");
	});

	it("reads the worktree's file from a subdirectory of it (#2940)", () => {
		const sub = path.join(at.wt, "sub");
		fs.mkdirSync(sub);
		expect(readFrom(sub, at.shared)).toBe("worktree\n");
	});

	it("keeps the shared tree when launched there", () => {
		expect(readFrom(at.shared, at.shared)).toBe("a\n");
	});

	it("keeps CLAUDE_PROJECT_DIR when launched in an unrelated repository", () => {
		fs.writeFileSync(path.join(at.elsewhere, "a.md"), "elsewhere\n");
		expect(readFrom(at.elsewhere, at.shared)).toBe("a\n");
	});

	it("reads the worktree when CLAUDE_PROJECT_DIR names that worktree (#4493)", () => {
		expect(readFrom(at.wt, at.wt)).toBe("worktree\n");
	});

	it("reads the worktree with CLAUDE_PROJECT_DIR unset", () => {
		expect(readFrom(at.wt, undefined)).toBe("worktree\n");
	});

	it("judges the worktree against a host the caller declares, over CLAUDE_PROJECT_DIR (#3327)", () => {
		fs.writeFileSync(path.join(at.elsewhere, "a.md"), "elsewhere\n");
		expect(
			readThrough(
				`require(${JSON.stringify(SEAM)}).worktreeRoot(undefined, { host: ${JSON.stringify(at.shared)} })`,
				at.wt,
				at.elsewhere,
			),
		).toBe("worktree\n");
	});

	it("keeps a declared host when launched in an unrelated repository with CLAUDE_PROJECT_DIR unset (#3327)", () => {
		fs.writeFileSync(path.join(at.elsewhere, "a.md"), "elsewhere\n");
		expect(
			readThrough(
				`require(${JSON.stringify(SEAM)}).worktreeRoot(undefined, { host: ${JSON.stringify(`${at.shared}/`)} })`,
				at.elsewhere,
				undefined,
			),
		).toBe("a\n");
	});

	describe("the cost of a session sitting in its own host, paid on every arbiter call (#6515)", () => {
		const costFrom = (
			tree: string,
			extra: Record<string, string> = {},
			host?: string,
		) => {
			const probe = path.join(dir, "probe.js");
			const args =
				host === undefined ? "" : `undefined, ${JSON.stringify({ host })}`;
			fs.writeFileSync(
				probe,
				`process.stdout.write(require(${JSON.stringify(SEAM)}).worktreeRoot(${args}))`,
			);
			const env = Object.fromEntries(
				Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
			);
			return callCost(probe, [], {
				cwd: tree,
				env: { ...env, CLAUDE_PROJECT_DIR: tree, ...extra },
			});
		};

		it("answers the host from its own .git directory, starting no git", () => {
			const r = costFrom(at.shared);
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual([]);
		});

		it("answers a declared linked worktree from its .git file, starting no git", () => {
			const r = costFrom(at.wt, {}, at.wt);
			expect(r.stdout).toBe(at.wt);
			expect(r.children).toEqual([]);
		});

		it("answers a linked worktree of the host from its .git file, starting no git (#8310)", () => {
			const r = costFrom(at.wt);
			expect(r.stdout).toBe(at.wt);
			expect(r.children).toEqual([]);
		});

		it("answers the host from a linked worktree of another repository, starting no git (#8310)", () => {
			const r = costFrom(at.wt, {}, at.elsewhere);
			expect(r.stdout).toBe(at.elsewhere);
			expect(r.children).toEqual([]);
		});

		it("asks git from a linked worktree's subdirectory (#8310)", () => {
			const sub = path.join(at.wt, "sub");
			fs.mkdirSync(sub);
			const r = costFrom(sub, {}, at.shared);
			expect(r.stdout).toBe(at.wt);
			expect(r.children).toContain("git rev-parse");
		});

		it("asks git where GIT_DIR is set, since it can move the tree", () => {
			const r = costFrom(at.shared, { GIT_DIR: path.join(at.shared, ".git") });
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual(["git rev-parse"]);
		});

		it.each([
			[
				"GIT_CONFIG_COUNT",
				(tree: string) => ({
					GIT_CONFIG_COUNT: "1",
					GIT_CONFIG_KEY_0: "core.worktree",
					GIT_CONFIG_VALUE_0: tree,
				}),
			],
			[
				"GIT_CONFIG_PARAMETERS",
				(tree: string) => ({
					GIT_CONFIG_PARAMETERS: `'core.worktree'='${tree}'`,
				}),
			],
		])(
			"answers without git where %s sets core.worktree, which git reads only from the repository's own config",
			(_, env) => {
				const git = spawnSync("git", ["rev-parse", "--show-toplevel"], {
					cwd: at.shared,
					encoding: "utf8",
					env: { ...process.env, ...env(at.elsewhere) },
				});
				expect(git.stdout.trim()).toBe(at.shared);
				const r = costFrom(at.shared, env(at.elsewhere));
				expect(r.stdout).toBe(at.shared);
				expect(r.children).toEqual([]);
			},
		);

		it("asks git where the host's config sets core.worktree", () => {
			spawnSync("git", ["-C", at.shared, "config", "core.worktree", at.shared]);
			const r = costFrom(at.shared);
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual(["git rev-parse"]);
		});

		it.each([
			[
				"on its section's header line",
				(c: string, tree: string) => `${c}[core] worktree = ${tree}\n`,
			],
			[
				"after two headers on one line",
				(c: string, tree: string) => `${c}[core][core] worktree = ${tree}\n`,
			],
			[
				"behind a byte-order mark",
				(c: string, tree: string) => `\uFEFF[core] worktree = ${tree}\n${c}`,
			],
			[
				"as a bare worktreeConfig key",
				(c: string) => `${c}[extensions]\n\tworktreeConfig\n`,
			],
		])(
			"asks git where the host's config sets a worktree key %s",
			(_, write) => {
				const config = path.join(at.shared, ".git", "config");
				fs.writeFileSync(
					config,
					write(fs.readFileSync(config, "utf8"), at.shared),
				);
				const r = costFrom(at.shared);
				expect(r.stdout).toBe(at.shared);
				expect(r.children).toEqual(["git rev-parse"]);
			},
		);

		const pointerTo = (gitDir: string) => {
			const host = path.join(dir, "pointer");
			fs.mkdirSync(host);
			fs.writeFileSync(path.join(host, ".git"), `gitdir: ${gitDir}\n`);
			return host;
		};

		it("answers a host whose .git file points at a repository of its own, starting no git", () => {
			const host = pointerTo(path.join(at.shared, ".git"));
			const r = costFrom(host, {}, host);
			expect(r.stdout).toBe(host);
			expect(r.children).toEqual([]);
		});

		it("asks git where the pointed repository keeps a config.worktree", () => {
			const gitDir = path.join(at.shared, ".git");
			fs.writeFileSync(path.join(gitDir, "config.worktree"), "");
			const host = pointerTo(gitDir);
			const r = costFrom(host, {}, host);
			expect(r.stdout).toBe(host);
			expect(r.children).toEqual(["git rev-parse"]);
		});

		it("asks git where the host's .git file points at a repository whose config sets core.worktree", () => {
			const host = pointerTo(path.join(at.shared, ".git"));
			spawnSync("git", ["-C", at.shared, "config", "core.worktree", at.shared]);
			const r = costFrom(host, {}, host);
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual(["git rev-parse", "git rev-parse"]);
		});

		it("asks git where the host's .git has a HEAD git rejects, so git walks on to the enclosing one", () => {
			const dotGit = path.join(at.shared, "sub", ".git");
			for (const entry of ["objects", "refs"])
				fs.mkdirSync(path.join(dotGit, entry), { recursive: true });
			fs.writeFileSync(path.join(dotGit, "HEAD"), "not a ref\n");
			fs.writeFileSync(path.join(dotGit, "config"), "");
			const r = costFrom(path.join(at.shared, "sub"));
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual(["git rev-parse", "git rev-parse"]);
		});

		it("asks git where the host's .git holds no repository, so git walks on to the enclosing one", () => {
			const sub = path.join(at.shared, "sub");
			fs.mkdirSync(path.join(sub, ".git"), { recursive: true });
			const r = costFrom(sub);
			expect(r.stdout).toBe(at.shared);
			expect(r.children).toEqual(["git rev-parse", "git rev-parse"]);
		});

		describe("a host on no repository's path", () => {
			let outside: string;
			beforeEach(() => {
				outside = mkDirOutsideRepo("host-root-outside-");
			});
			afterEach(() => fs.rmSync(outside, { recursive: true, force: true }));

			it("answers the host, starting no git", () => {
				const r = costFrom(outside);
				expect(r.stdout).toBe(outside);
				expect(r.children).toEqual([]);
			});

			it("asks git where GIT_DIR is set, since it names a repository from anywhere", () => {
				const r = costFrom(outside, {
					GIT_DIR: path.join(at.shared, ".git"),
				});
				expect(r.stdout).toBe(outside);
				expect(r.children).toEqual(["git rev-parse"]);
			});

			it("asks git where a directory above is a bare repository, which git finds by its HEAD", () => {
				const refs = path.join(
					bareRepo.instantiate(path.join(outside, "bare.git")),
					"refs",
				);
				const r = costFrom(refs);
				expect(r.stdout).toBe(refs);
				expect(r.children).toEqual(["git rev-parse"]);
			});
		});
	});

	describe("hostRoot, one store for a worktree session's hooks and Bash (#4493)", () => {
		const readFromHost = (cwd: string, projectDir: string | undefined) =>
			readThrough(
				`require(${JSON.stringify(SEAM)}).hostRoot()`,
				cwd,
				projectDir,
			);

		it("answers the main checkout for a CLAUDE_PROJECT_DIR naming a linked worktree", () => {
			expect(readFromHost(at.wt, at.wt)).toBe("a\n");
		});

		it("answers the same main checkout with CLAUDE_PROJECT_DIR unset, from that worktree", () => {
			expect(readFromHost(at.wt, undefined)).toBe("a\n");
		});

		it("keeps a CLAUDE_PROJECT_DIR naming an unrelated main checkout", () => {
			fs.writeFileSync(path.join(at.elsewhere, "a.md"), "elsewhere\n");
			expect(readFromHost(at.wt, at.elsewhere)).toBe("elsewhere\n");
		});

		describe("the cost of a declared linked worktree, paid once per hook call (#6014)", () => {
			const costFrom = (
				projectDir: string,
				extra: Record<string, string> = {},
			) => {
				const probe = path.join(dir, "probe.js");
				fs.writeFileSync(
					probe,
					`process.stdout.write(require(${JSON.stringify(SEAM)}).hostRoot())`,
				);
				const env = Object.fromEntries(
					Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
				);
				return callCost(probe, [], {
					cwd: projectDir,
					env: { ...env, CLAUDE_PROJECT_DIR: projectDir, ...extra },
				});
			};

			it("reads the main checkout from the .git file and commondir, starting no git", () => {
				const r = costFrom(at.wt);
				expect(r.stdout).toBe(at.shared);
				expect(r.children).toEqual([]);
			});

			it("asks git where the gitdir has no commondir", () => {
				const tree = fs.realpathSync(
					path.join(submoduleShaped.instantiate(path.join(dir, "sm")), "tree"),
				);
				const r = costFrom(tree);
				expect(r.stdout).toBe(tree);
				expect(r.children).toEqual(["git rev-parse"]);
			});

			it.each(["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"])(
				"asks git where %s is set, since it overrides the .git file",
				(name) => {
					const value =
						name === "GIT_WORK_TREE" ? at.wt : path.join(at.shared, ".git");
					const r = costFrom(at.wt, { [name]: value });
					expect(r.stdout).toBe(at.shared);
					expect(r.children).toEqual(["git rev-parse"]);
				},
			);

			it("asks git where GIT_DIR is set but empty", () => {
				const r = costFrom(at.wt, { GIT_DIR: "" });
				expect(r.children).toEqual(["git rev-parse"]);
			});

			it("resolves a relative gitdir through a symlink physically, as git does", () => {
				const registration = /^gitdir: (.+)$/m.exec(
					fs.readFileSync(path.join(at.wt, ".git"), "utf8"),
				)?.[1];
				fs.mkdirSync(path.join(dir, "deep", "x"), { recursive: true });
				fs.symlinkSync(path.join(dir, "deep", "x"), path.join(dir, "hop"));
				fs.writeFileSync(
					path.join(at.wt, ".git"),
					`gitdir: ../hop/../../${path.relative(dir, String(registration))}\n`,
				);
				const r = costFrom(at.wt);
				expect(r.stdout).toBe(at.shared);
				expect(r.children).toEqual([]);
			});

			it("asks git where the worktree's gitdir has lost its HEAD", () => {
				const registration = /^gitdir: (.+)$/m.exec(
					fs.readFileSync(path.join(at.wt, ".git"), "utf8"),
				)?.[1];
				fs.rmSync(path.join(String(registration), "HEAD"));
				const r = costFrom(at.wt);
				expect(r.stdout).toBe(at.wt);
				expect(r.children).toEqual(["git rev-parse"]);
			});
		});
	});

	describe("adoptHostRoot, one main checkout for the run and its children (#4486)", () => {
		const readAdopted = (cwd: string, projectDir: string | undefined) => {
			const seam = `require(${JSON.stringify(SEAM)})`;
			return readThrough(
				`((r) => r === process.env.CLAUDE_PROJECT_DIR && r === require("fs").realpathSync(r) ? r : "/no-agreement")(${seam}.adoptHostRoot())`,
				cwd,
				projectDir,
			);
		};

		it("adopts the main checkout from a linked worktree, declared or not", () => {
			expect(readAdopted(at.wt, at.wt)).toBe("a\n");
			expect(readAdopted(at.wt, undefined)).toBe("a\n");
		});

		it("adopts the dereferenced main checkout through a symlink to it", () => {
			const link = path.join(dir, "linked-shared");
			fs.symlinkSync(at.shared, link);
			expect(readAdopted(at.wt, link)).toBe("a\n");
			expect(readAdopted(link, undefined)).toBe("a\n");
		});

		it("adopts no guess where git names no checkout", () => {
			const outside = mkDirOutsideRepo("adopt-host-");
			try {
				const { CLAUDE_PROJECT_DIR: _, ...env } = process.env;
				const r = keptSpawn("boundary").spawnSync(
					process.execPath,
					[
						"-e",
						`require(${JSON.stringify(SEAM)}).adoptHostRoot(); process.stdout.write(String(process.env.CLAUDE_PROJECT_DIR))`,
					],
					{ cwd: outside, encoding: "utf8", env },
				);
				expect(r.stdout).toBe("undefined");
			} finally {
				fs.rmSync(outside, { recursive: true, force: true });
			}
		});
	});

	describe("sessionTree, the tree a hook input's cwd names (#4234)", () => {
		const readFromSession = (input: Record<string, string>) =>
			readThrough(
				`require(${JSON.stringify(SEAM)}).sessionTree(${JSON.stringify(input)})`,
				at.shared,
				at.shared,
			);

		it("answers the linked worktree for a cwd inside it", () => {
			const sub = path.join(at.wt, "sub");
			fs.mkdirSync(sub);
			expect(readFromSession({ cwd: sub })).toBe("worktree\n");
		});

		it("answers the shared tree for a cwd that is the shared tree", () => {
			expect(readFromSession({ cwd: at.shared })).toBe("a\n");
		});

		it("answers the process's tree for an input naming no cwd", () => {
			expect(
				readThrough(
					`require(${JSON.stringify(SEAM)}).sessionTree({})`,
					at.wt,
					at.shared,
				),
			).toBe("worktree\n");
		});

		it("answers null for a cwd outside any repository, never the shared tree", () => {
			const outside = mkDirOutsideRepo("session-tree-");
			try {
				const r = keptSpawn("boundary").spawnSync(
					process.execPath,
					[
						"-e",
						`process.stdout.write(String(require(${JSON.stringify(SEAM)}).sessionTree({ cwd: ${JSON.stringify(outside)} })))`,
					],
					{
						cwd: at.shared,
						encoding: "utf8",
						env: { ...process.env, CLAUDE_PROJECT_DIR: at.shared },
					},
				);
				expect(r.stdout).toBe("null");
			} finally {
				fs.rmSync(outside, { recursive: true, force: true });
			}
		});
	});

	describe("resolveCommitHost, the JS half of hook-root.sh (#3830)", () => {
		const readFromCommitHost = (cwd: string, projectDir: string | undefined) =>
			readThrough(
				`require(${JSON.stringify(SEAM)}).resolveCommitHost()`,
				cwd,
				projectDir,
			);

		it("answers the shared tree from a linked worktree with CLAUDE_PROJECT_DIR unset", () => {
			expect(readFromCommitHost(at.wt, undefined)).toBe("a\n");
		});

		it("answers the shared tree where CLAUDE_PROJECT_DIR names another repository", () => {
			fs.writeFileSync(path.join(at.elsewhere, "a.md"), "elsewhere\n");
			expect(readFromCommitHost(at.wt, at.elsewhere)).toBe("a\n");
		});

		it("answers the main checkout for a CLAUDE_PROJECT_DIR sharing the common dir, the worktree itself included (#4493)", () => {
			expect(readFromCommitHost(at.wt, at.shared)).toBe("a\n");
			expect(readFromCommitHost(at.wt, at.wt)).toBe("a\n");
		});

		it("answers the top level of a plain checkout whose git directory sits elsewhere under the name .git", () => {
			const tree = path.join(dir, "septree");
			fs.mkdirSync(path.join(dir, "sep"));
			spawnSync("git", [
				"init",
				"-q",
				`--separate-git-dir=${path.join(dir, "sep", ".git")}`,
				tree,
			]);
			fs.writeFileSync(path.join(tree, "a.md"), "septree\n");
			expect(readFromCommitHost(tree, undefined)).toBe("septree\n");
		});

		it("answers the working directory in a bare repository, which has no top level, and says so on stderr", () => {
			const bare = bareRepo.instantiate(path.join(dir, "bare.git"));
			fs.writeFileSync(path.join(bare, "a.md"), "bare\n");
			const r = spawnThrough(
				`require(${JSON.stringify(SEAM)}).resolveCommitHost()`,
				bare,
				undefined,
			);
			expect(r.stdout).toBe("bare\n");
			expect(r.stderr).toContain(
				`host-root: git named no top level for ${fs.realpathSync(bare)}`,
			);
		});

		it("says so on stderr from inside a git directory, where the answer is no store a hook reads", () => {
			const inside = path.join(at.shared, ".git");
			fs.writeFileSync(path.join(inside, "a.md"), "inside\n");
			const r = spawnThrough(
				`require(${JSON.stringify(SEAM)}).resolveCommitHost()`,
				inside,
				undefined,
			);
			expect(r.stdout).toBe("inside\n");
			expect(r.stderr).toContain("host-root: git named no top level");
		});
	});

	describe("readGitDirs, the git and common dirs read from files alone (#7623)", () => {
		beforeEach(() => {
			for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"])
				vi.stubEnv(name, undefined);
		});

		it("gives a main checkout its .git directory as both", () => {
			const dotGit = path.join(at.shared, ".git");
			expect(readGitDirs(at.shared)).toEqual({
				gitDir: dotGit,
				commonDir: dotGit,
			});
		});

		it("gives a linked worktree its registration and the shared .git", () => {
			const dirs = readGitDirs(at.wt);
			expect(dirs?.commonDir).toBe(
				fs.realpathSync(path.join(at.shared, ".git")),
			);
			expect(path.dirname(String(dirs?.gitDir))).toBe(
				path.join(String(dirs?.commonDir), "worktrees"),
			);
		});

		it("gives a .git file with no commondir its gitdir as both", () => {
			const tree = path.join(
				submoduleShaped.instantiate(path.join(dir, "sm")),
				"tree",
			);
			const gitDir = fs.realpathSync(path.join(dir, "sm", "modules", "sub"));
			expect(readGitDirs(tree)).toEqual({ gitDir, commonDir: gitDir });
		});

		it("reads nothing where no .git sits at the directory", () => {
			expect(readGitDirs(dir)).toBeNull();
		});

		it("reads nothing where GIT_DIR redirects git", () => {
			vi.stubEnv("GIT_DIR", path.join(at.shared, ".git"));
			expect(readGitDirs(at.wt)).toBeNull();
		});
	});
});
