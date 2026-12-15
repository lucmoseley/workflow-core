// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initGitRepo } from "./git-fixture.ts";
import { shellQuote } from "./sh-quote.mts";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);
const SHIM = path.join(repoRoot, "scripts/lib/host-git-guard/git");

let dir: string;
let host: string;
let hostCommon: string;
let other: string;
let wt: string;

const head = (repo: string) =>
	execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim();

const shim = (
	args: string[],
	cwd = host,
	env: NodeJS.ProcessEnv = { WFC_HOST_GIT_DIR: hostCommon },
) =>
	spawnSync(SHIM, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...env },
		// guess, #3400
		timeout: 10_000,
	});

beforeAll(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-hgg-")));
	const hooks = path.join(dir, "no-hooks");
	fs.mkdirSync(hooks);
	host = path.join(dir, "host");
	other = path.join(dir, "other");
	wt = path.join(dir, "wt");
	initGitRepo(host, hooks);
	initGitRepo(other, hooks);
	execFileSync("git", ["-C", host, "worktree", "add", "-q", "--detach", wt]);
	fs.mkdirSync(path.join(host, "scratch"));
	hostCommon = path.join(host, ".git");
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const expectRefused = (r: ReturnType<typeof shim>, sub: string) => {
	expect(r.status, r.stderr).toBe(128);
	expect(r.stderr).toContain(`host-git-guard: refused \`git ${sub}\``);
};

describe("a write to the host repository", () => {
	it.each([
		["a commit in its root", ["commit", "-q", "--allow-empty", "-m", "A"], ""],
		[
			"a commit from a directory that missed its fixture",
			["commit", "-q", "--allow-empty", "-m", "A"],
			"scratch",
		],
		["a reset", ["reset", "-q", "--hard", "HEAD"], ""],
		["an update-ref", ["update-ref", "refs/heads/x", "HEAD"], ""],
		["a read-tree", ["read-tree", "HEAD"], ""],
		["a new branch", ["branch", "x"], ""],
		["a new tag", ["tag", "x"], ""],
		["a config set", ["config", "user.name", "x"], ""],
		["a worktree add", ["worktree", "add", "--detach", "../wt2"], ""],
		["a stash", ["stash"], ""],
		["a symbolic-ref set", ["symbolic-ref", "HEAD", "refs/heads/x"], ""],
		["an unlisted subcommand", ["pack-refs", "--all"], ""],
		[
			"a commit behind a valued global option",
			["--attr-source", "HEAD", "commit", "-q", "--allow-empty", "-m", "A"],
			"",
		],
		[
			"a commit behind --shallow-file",
			["--shallow-file", "s", "commit", "-q", "--allow-empty", "-m", "A"],
			"",
		],
		[
			"a config value that looks like an option",
			["config", "core.foo", "-1"],
			"",
		],
		[
			"an init that moves the git dir",
			["init", "--separate-git-dir", "../moved"],
			"",
		],
	])("is refused: %s", (_, args, sub) => {
		const before = head(host);
		const r = shim(args, path.join(host, sub));
		expectRefused(r, args[args[0].startsWith("-") ? 2 : 0]);
		expect(head(host)).toBe(before);
		expect(fs.existsSync(path.join(dir, "moved"))).toBe(false);
		expect(fs.existsSync(path.join(dir, "wt2"))).toBe(false);
	});

	it("is refused through -C from elsewhere", () => {
		const r = shim(
			["-C", host, "commit", "-q", "--allow-empty", "-m", "A"],
			dir,
		);
		expectRefused(r, "commit");
	});

	it("is refused from a linked worktree of the host", () => {
		const before = head(wt);
		const r = shim(["commit", "-q", "--allow-empty", "-m", "A"], wt);
		expectRefused(r, "commit");
		expect(head(wt)).toBe(before);
	});
});

describe("a read of the host repository", () => {
	it.each([
		[["status", "--porcelain"]],
		[["log", "-1", "--format=%s"]],
		[["rev-parse", "HEAD"]],
		[["branch", "--show-current"]],
		[["branch", "-a"]],
		[["branch", "--list", "main"]],
		[["tag", "-l"]],
		[["config", "--get", "user.name"]],
		[["config", "user.name"]],
		[["worktree", "list"]],
		[["stash", "list"]],
		[["remote", "-v"]],
		[["symbolic-ref", "HEAD"]],
		[["reflog", "-n", "1"]],
		[["reflog", "HEAD"]],
		[["branch", "--format", "%(refname)"]],
		[["show-branch"]],
		[["archive", "--format=tar", "-o", "/dev/null", "HEAD"]],
		[["write-tree"]],
	])("runs: git %j", (args) => {
		const r = shim(args);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).not.toContain("host-git-guard");
	});

	it("checks a patch, and refuses applying one (#3399)", () => {
		const patch = path.join(dir, "new-file.patch");
		fs.writeFileSync(
			patch,
			"--- /dev/null\n+++ b/new-file\n@@ -0,0 +1 @@\n+x\n",
		);
		for (const flag of ["--check", "--stat", "--numstat", "--summary"]) {
			const r = shim(["apply", flag, patch]);
			expect(r.status, r.stderr).toBe(0);
		}
		for (const args of [
			["--check", "--apply"],
			["--check", "--appl"],
			["--stat", "--ap"],
			["--check", "--no-check"],
		])
			expectRefused(shim(["apply", ...args, patch]), "apply");
		expect(fs.existsSync(path.join(host, "new-file"))).toBe(false);
	});

	it("writes an object, which moves no ref", () => {
		const r = spawnSync(SHIM, ["hash-object", "-w", "--stdin"], {
			cwd: host,
			input: "x",
			encoding: "utf8",
			env: { ...process.env, WFC_HOST_GIT_DIR: hostCommon },
		});
		expect(r.status, r.stderr).toBe(0);
	});

	it("passes git's output through", () => {
		expect(shim(["log", "-1", "--format=%s"]).stdout).toBe("init\n");
	});
});

describe("a write anywhere else", () => {
	it("runs in another repository", () => {
		const before = head(other);
		const r = shim(["commit", "-q", "--allow-empty", "-m", "B"], other);
		expect(r.status, r.stderr).toBe(0);
		expect(head(other)).not.toBe(before);
	});

	it("runs a git init inside the host", () => {
		const r = shim(["init", "-q", path.join(host, "scratch", "fresh")]);
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(path.join(host, "scratch", "fresh", ".git"))).toBe(
			true,
		);
	});

	it("runs an init that moves the git dir of a new directory inside the host", () => {
		const r = shim([
			"init",
			"-q",
			"--separate-git-dir",
			path.join(dir, "sep.git"),
			path.join(host, "scratch", "sep"),
		]);
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(path.join(dir, "sep.git", "HEAD"))).toBe(true);
	});

	it("runs a config write to another file from inside the host", () => {
		const file = path.join(dir, "other.cfg");
		const r = shim(["config", "-f", file, "a.b", "c"]);
		expect(r.status, r.stderr).toBe(0);
		expect(fs.readFileSync(file, "utf8")).toContain("b = c");
	});
});

describe("the write pre-check, decided from repository files (#7815)", () => {
	let bin: string;
	let log: string;
	beforeAll(() => {
		bin = path.join(dir, "counted");
		log = path.join(bin, "spawns");
		fs.mkdirSync(bin);
		const real = execFileSync("sh", ["-c", "command -v git"], {
			encoding: "utf8",
			env: {
				...process.env,
				PATH: (process.env.PATH ?? "")
					.split(path.delimiter)
					.filter((d) => d !== path.dirname(SHIM))
					.join(path.delimiter),
			},
		}).trim();
		fs.writeFileSync(
			path.join(bin, "git"),
			`#!/bin/sh\nprintf '%s\\n' "$*" >>${shellQuote(log)}\nexec ${shellQuote(real)} "$@"\n`,
			{ mode: 0o755 },
		);
	});
	const counted = (
		args: string[],
		cwd: string,
		env: NodeJS.ProcessEnv = {},
	) => {
		fs.writeFileSync(log, "");
		const r = shim(args, cwd, {
			WFC_HOST_GIT_DIR: hostCommon,
			PATH: [path.dirname(SHIM), bin, process.env.PATH].join(path.delimiter),
			...env,
		});
		const spawns = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
		return { r, spawns };
	};
	const preCheck = "rev-parse --path-format=absolute --git-common-dir";

	it("makes one git spawn for a write to a repository of the test's own", () => {
		const here = counted(["commit", "-q", "--allow-empty", "-m", "D"], other);
		expect(here.r.status, here.r.stderr).toBe(0);
		expect(here.spawns).toEqual(["commit -q --allow-empty -m D"]);
		const moved = counted(
			["-C", other, "commit", "-q", "--allow-empty", "-m", "E"],
			host,
		);
		expect(moved.r.status, moved.r.stderr).toBe(0);
		expect(moved.spawns).toEqual([`-C ${other} commit -q --allow-empty -m E`]);
	});

	it("still refuses a host write through a linked worktree outside the host directory", () => {
		const before = head(wt);
		const { r } = counted(
			["-C", wt, "commit", "-q", "--allow-empty", "-m", "F"],
			other,
		);
		expectRefused(r, "commit");
		expect(head(wt)).toBe(before);
	});

	it("asks git where a steering variable or option names the repository", () => {
		const viaEnv = counted(["commit", "-q", "--allow-empty", "-m", "G"], dir, {
			GIT_DIR: path.join(other, ".git"),
			GIT_WORK_TREE: other,
		});
		expect(viaEnv.r.status, viaEnv.r.stderr).toBe(0);
		expect(viaEnv.spawns).toEqual([preCheck, "commit -q --allow-empty -m G"]);
		const bare = counted(
			["--bare", "update-ref", "refs/heads/z", "HEAD"],
			other,
		);
		expect(bare.spawns).toEqual([
			`--bare ${preCheck}`,
			"--bare update-ref refs/heads/z HEAD",
		]);
		const viaLead = counted(
			[
				"--git-dir",
				path.join(host, ".git"),
				"update-ref",
				"refs/heads/y",
				"HEAD",
			],
			other,
		);
		expectRefused(viaLead.r, "update-ref");
	});
});

describe("a write steered into the host from a repository of the test's own (#7987)", () => {
	let pusher: string;
	let dest: string;
	const hasHostRef = (ref: string) =>
		spawnSync("git", ["-C", host, "rev-parse", "-q", "--verify", ref])
			.status === 0;
	const readHostObjects = () =>
		execFileSync("git", ["-C", host, "count-objects"], { encoding: "utf8" });
	beforeAll(() => {
		pusher = path.join(dir, "pusher");
		dest = path.join(dir, "dest.git");
		initGitRepo(pusher, path.join(dir, "no-hooks"));
		fs.mkdirSync(path.join(pusher, "sub"));
		execFileSync("git", ["-C", pusher, "remote", "add", "h", host]);
		execFileSync("git", ["init", "-q", "--bare", dest]);
		execFileSync("git", [
			"-C",
			dest,
			"config",
			"receive.advertisePushOptions",
			"true",
		]);
		fs.writeFileSync(path.join(pusher, "new.md"), "n\n");
	});

	it.each([
		[
			"an absolute GIT_INDEX_FILE, through -C",
			() => path.join(hostCommon, "index"),
			["-C", "pusher", "add", "new.md"],
			"",
		],
		[
			"a GIT_INDEX_FILE read from the work tree's top",
			() => "../host/.git/index",
			["add", "new.md"],
			"pusher",
		],
		[
			"a relative GIT_INDEX_FILE from a subdirectory",
			() => "../host/.git/index",
			["add", "../new.md"],
			"pusher/sub",
		],
		[
			"a linked worktree's GIT_INDEX_FILE",
			() => path.join(hostCommon, "worktrees", "wt", "index"),
			["add", "new.md"],
			"pusher",
		],
		[
			"a relative GIT_INDEX_FILE beside a bare repository, read from git's cwd",
			() => "host/.git/index",
			["--git-dir", "dest.git", "read-tree", "--empty"],
			"",
		],
		[
			"a status, which refreshes the index",
			() => path.join(hostCommon, "index"),
			["status", "--porcelain"],
			"pusher",
		],
	])("refuses %s", (_, index, args, cwd) => {
		const before = fs.readFileSync(path.join(hostCommon, "index"));
		const r = shim(args, path.join(dir, cwd), {
			WFC_HOST_GIT_DIR: hostCommon,
			GIT_INDEX_FILE: index(),
		});
		expectRefused(r, args[args[0].startsWith("-") ? 2 : 0]);
		expect(r.stderr).toContain("GIT_INDEX_FILE names a path inside it");
		expect(fs.readFileSync(path.join(hostCommon, "index"))).toEqual(before);
	});

	it.each([
		[["commit", "-q", "--allow-empty", "-m", "O"]],
		[["hash-object", "-w", "--stdin"]],
	])("refuses git %j whose GIT_OBJECT_DIRECTORY is the host's", (args) => {
		const before = readHostObjects();
		const r = shim(args, pusher, {
			WFC_HOST_GIT_DIR: hostCommon,
			GIT_OBJECT_DIRECTORY: path.join(hostCommon, "objects"),
		});
		expectRefused(r, args[0]);
		expect(r.stderr).toContain("GIT_OBJECT_DIRECTORY names a path inside it");
		expect(readHostObjects()).toBe(before);
	});

	it.each([
		["GIT_INDEX_FILE", () => path.join(dir, "own-index"), ["add", "new.md"]],
		[
			"GIT_OBJECT_DIRECTORY",
			() => path.join(pusher, ".git", "objects"),
			["commit", "-q", "--allow-empty", "-m", "own"],
		],
	])(
		"runs the refused write where %s names the test's own repository",
		(name, value, args) => {
			const r = shim(args, pusher, {
				WFC_HOST_GIT_DIR: hostCommon,
				[name]: value(),
			});
			expect(r.status, r.stderr).toBe(0);
		},
	);

	it.each([
		["its git dir", () => ["push", "-q", hostCommon], "", () => hostCommon],
		["its work tree", () => ["push", "-q", host], "", () => host],
		["a file URL", () => ["push", "-q", `file://${host}`], "", () => host],
		[
			"a path read from the work tree's top",
			() => ["push", "-q", "../host"],
			"",
			() => `${pusher}/../host`,
		],
		[
			"the same path from a subdirectory",
			() => ["push", "-q", "../host"],
			"sub",
			() => `${pusher}/../host`,
		],
		["its linked worktree", () => ["push", "-q", wt], "", () => wt],
		["--repo", () => ["push", "-q", `--repo=${host}`], "", () => host],
		["a remote named for it", () => ["push", "-q", "h"], "", () => host],
		[
			"a relative path beside a bare repository, read from git's cwd",
			() => ["--git-dir", "dest.git", "push", "-q", "host"],
			"..",
			() => `${dir}/host`,
		],
		[
			"its git dir, through send-pack",
			() => ["send-pack", hostCommon],
			"",
			() => hostCommon,
		],
	])("refuses a push to the host named by %s", (_, args, sub, url) => {
		const r = shim(
			[...args(), "HEAD:refs/heads/pushed"],
			path.join(pusher, sub),
		);
		expectRefused(r, args()[args()[0].startsWith("-") ? 2 : 0]);
		expect(r.stderr).toContain(`its remote ${url()} is the host`);
		expect(hasHostRef("refs/heads/pushed")).toBe(false);
	});

	it("refuses a push naming no repository where a remote is the host", () => {
		const r = shim(["push", "-q"], pusher);
		expectRefused(r, "push");
		expect(r.stderr).toContain(`its remote ${host} is the host`);
	});

	it("runs a push to another repository", () => {
		const r = shim(
			["-C", pusher, "push", "-q", "-o", "x", dest, "HEAD:refs/heads/pushed"],
			host,
		);
		expect(r.status, r.stderr).toBe(0);
		expect(
			execFileSync("git", ["-C", dest, "rev-parse", "refs/heads/pushed"], {
				encoding: "utf8",
			}).trim(),
		).toBe(head(pusher));
	});
});

describe("the host and the real git, unnamed", () => {
	it("takes the host as the repository holding the shim", () => {
		const r = spawnSync(SHIM, ["update-ref", "--stdin"], {
			cwd: repoRoot,
			input: "",
			encoding: "utf8",
			env: { ...process.env, WFC_HOST_GIT_DIR: "" },
		});
		expectRefused(r, "update-ref");
	});

	it("takes the host from the shim, not from a spawn's own GIT_DIR", () => {
		const r = spawnSync(SHIM, ["commit", "-q", "--allow-empty", "-m", "C"], {
			cwd: other,
			encoding: "utf8",
			env: {
				...process.env,
				WFC_HOST_GIT_DIR: "",
				GIT_DIR: path.join(other, ".git"),
			},
		});
		expect(r.status, r.stderr).toBe(0);
	});

	const buildOnPath = (dirs: string[], rest = process.env.PATH) => ({
		WFC_HOST_GIT_DIR: hostCommon,
		PATH: [...dirs, rest].join(path.delimiter),
	});
	const expectResolvesPastGuard = (dirs: string[]) => {
		const r = shim(["rev-parse", "HEAD"], host, buildOnPath(dirs));
		expect(
			r.error,
			"the shim and a git on PATH called each other",
		).toBeUndefined();
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout.trim()).toBe(head(host));
	};
	const callsBack = () => {
		const fake = path.join(dir, "fake-git");
		fs.mkdirSync(fake, { recursive: true });
		fs.writeFileSync(
			path.join(fake, "git"),
			`#!/bin/sh\nexec ${shellQuote(SHIM)} "$@"\n`,
			{
				mode: 0o755,
			},
		);
		return fake;
	};

	it("skips a second spelling of its own directory on PATH", () => {
		const alias = path.join(dir, "guard-alias");
		if (!fs.existsSync(alias)) fs.symlinkSync(path.dirname(SHIM), alias);
		expectResolvesPastGuard([path.dirname(SHIM), alias]);
	});

	it("never takes a git ahead of it on PATH that execs the shim back (#3400)", () => {
		expectResolvesPastGuard([callsBack(), path.dirname(SHIM)]);
	});

	it("still refuses a host write with that git ahead of it (#3400)", () => {
		const r = shim(
			["update-ref", "refs/heads/x", "HEAD"],
			host,
			buildOnPath([callsBack(), path.dirname(SHIM)]),
		);
		expectRefused(r, "update-ref");
	});

	const isolated = (args: string[], real = process.env.WFC_HOST_GIT_REAL) => {
		const bin = path.join(dir, "isolated-bin");
		fs.mkdirSync(bin, { recursive: true });
		if (!fs.existsSync(path.join(bin, "git")))
			fs.symlinkSync(SHIM, path.join(bin, "git"));
		return spawnSync("git", args, {
			cwd: host,
			input: "",
			encoding: "utf8",
			env: {
				...process.env,
				WFC_HOST_GIT_DIR: hostCommon,
				WFC_HOST_GIT_REAL: real,
				PATH: bin,
			},
		});
	};

	it("runs the setups' real git as a symlinked PATH's only git (#3399)", () => {
		const r = isolated(["rev-parse", "HEAD"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout.trim()).toBe(head(host));
		expectRefused(isolated(["update-ref", "--stdin"]), "update-ref");
	});

	it("exits 127 there without a real git from the setups, or with itself as one (#3399)", () => {
		for (const real of ["", SHIM]) {
			const r = isolated(["rev-parse", "HEAD"], real);
			expect(r.status, r.stderr).toBe(127);
			expect(r.stderr).toContain("no git on PATH after this one");
		}
	});

	it("skips another checkout's copy of the shim, either side of it (#3400)", () => {
		const copy = path.join(dir, "checkout-b", "host-git-guard");
		fs.mkdirSync(copy, { recursive: true });
		fs.copyFileSync(SHIM, path.join(copy, "git"));
		fs.chmodSync(path.join(copy, "git"), 0o755);
		expectResolvesPastGuard([path.dirname(SHIM), copy]);
		expectResolvesPastGuard([copy, path.dirname(SHIM)]);
	});

	it("stops a git that calls it back where it is off PATH, at its depth ceiling (#3400)", () => {
		const rest = (process.env.PATH ?? "")
			.split(path.delimiter)
			.filter((d) => d !== path.dirname(SHIM))
			.join(path.delimiter);
		const r = shim(
			["rev-parse", "HEAD"],
			host,
			buildOnPath([callsBack()], rest),
		);
		expect(
			r.error,
			"the shim and a git on PATH called each other",
		).toBeUndefined();
		expect(r.status).toBe(127);
		expect(r.stderr).toContain("calls this guard back (#3400)");
	});
});

describe("the suite's wiring in vitest.setup.ts", () => {
	it("puts the shim first on this worker's PATH", () => {
		expect(process.env.PATH?.split(path.delimiter)[0]).toBe(path.dirname(SHIM));
		expect(process.env.WFC_HOST_GIT_REAL).toBeTruthy();
		expect(
			path.basename(path.dirname(process.env.WFC_HOST_GIT_REAL ?? "")),
		).not.toBe("host-git-guard");
		expect(process.env.WFC_HOST_GIT_DIR).toBe(
			execFileSync(
				"git",
				["rev-parse", "--path-format=absolute", "--git-common-dir"],
				{ cwd: repoRoot, encoding: "utf8" },
			).trim(),
		);
	});

	it("refuses a write to this checkout's repository", () => {
		const r = spawnSync("git", ["update-ref", "--stdin"], {
			cwd: repoRoot,
			input: "",
			encoding: "utf8",
		});
		expectRefused(r, "update-ref");
	});
});
