// @vitest-environment node
// git-identity-exempt: #5540

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-git-fixture-identity.js");

let dir: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });

const identityRepo = defineTemplate(identityRepoTemplate);

const track = (rel: string, body: string) => {
	fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
	git("add", "--", rel);
};

const run = (...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, GITHUB_ACTIONS: "" },
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};

beforeEach(() => {
	dir = identityRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "git-fixture-identity-")),
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a test file that raw-inits and raw-commits one repo (mantahostels#2310's shape)", () => {
	it("fails when the repo gets no identity, and names the fix", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("init", "-q");\ngit("commit", "-qm", "seed");\n',
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/fixture-x.test.ts");
		expect(r.out).toContain("no identity");
		expect(r.out).toContain("git-identity-exempt:");
		expect(r.out).toContain("setIdentity(<repo>)");
	});

	it("still fails on user.email alone — git also needs user.name (mantahostels#2355's spec review, F1)", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("init", "-q");\n' +
				'git("config", "user.email", "test@example.com");\n' +
				'git("commit", "-qm", "seed");\n',
		);
		const r = run();
		expect(r.status).toBe(1);
	});

	it("passes when the repo gets a config user.email/user.name pair", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("init", "-q");\n' +
				'git("config", "user.email", "test@example.com");\n' +
				'git("config", "user.name", "test");\n' +
				'git("commit", "-qm", "seed");\n',
		);
		const r = run();
		expect(r.status).toBe(0);
	});

	it("passes when identity is set with the inline -c form", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "seed");\n' +
				'git("init", "-q");\n',
		);
		const r = run();
		expect(r.status).toBe(0);
	});

	it("passes on an init-only fixture", () => {
		track("scripts/fixture-x.test.ts", 'git("init", "-q");\n');
		const r = run();
		expect(r.status).toBe(0);
	});

	it("drops the file on a git-identity-exempt comment naming an issue", () => {
		track(
			"scripts/fixture-x.test.ts",
			"// git-identity-exempt: #999\n" +
				'git("init", "-q");\n' +
				'git("commit", "-qm", "seed");\n',
		);
		const r = run();
		expect(r.status).toBe(0);
	});

	it("refuses a git-identity-exempt comment carrying prose", () => {
		track(
			"scripts/fixture-x.test.ts",
			"// git-identity-exempt: this repo never actually commits\n" +
				'git("init", "-q");\n' +
				'git("commit", "-qm", "seed");\n',
		);
		expect(run().status).toBe(1);
	});
});

describe("two repos in one file, keyed by their own variable", () => {
	it("passes committing into an already-identitied repo while a separate raw init stays bare", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q"], { cwd: fresh });\n' +
				'execFileSync("git", ["commit", "-qm", "x"], { cwd: shared });\n',
		);
		const r = run();
		expect(r.status).toBe(0);
	});

	it("fails the one key that is both raw-inited and raw-committed with no identity, naming that key alone, independent of a clean sibling key", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q"], { cwd: a });\n' +
				'execFileSync("git", ["config", "user.email", "t@t"], { cwd: a });\n' +
				'execFileSync("git", ["config", "user.name", "t"], { cwd: a });\n' +
				'execFileSync("git", ["commit", "-qm", "x"], { cwd: a });\n' +
				'execFileSync("git", ["init", "-q"], { cwd: b });\n' +
				'execFileSync("git", ["commit", "-qm", "y"], { cwd: b });\n',
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("no identity");
		const j = run("--json").json();
		expect(j.findings).toHaveLength(1);
		expect(j.findings[0].repos).toEqual(["b"]);
	});

	it("still sees a raw commit call site the formatter wraps across several lines (mantahostels#2355's spec review, F3)", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q"], { cwd: repo });\n' +
				'execFileSync(\n"git",\n["commit", "-qm", "x"],\n{ cwd: repo },\n);\n',
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("repo");
	});

	it("tolerates a config call the formatter wraps across several lines", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q"], { cwd: sb.repo });\n' +
				'execFileSync("git", ["config", "user.email", "t@t"], {\n' +
				"\tcwd: sb.repo,\n" +
				"});\n" +
				'execFileSync("git", ["config", "user.name", "t"], { cwd: sb.repo });\n' +
				'execFileSync("git", ["commit", "-qm", "x"], { cwd: sb.repo });\n',
		);
		const r = run();
		expect(r.status).toBe(0);
	});
});

const expectBare = (...repos: string[]) => {
	const r = run();
	expect(r.status).toBe(1);
	expect(r.out).toContain("setIdentity(<repo>)");
	expect(run("--json").json().findings[0].repos).toEqual(repos);
};

describe("a git array that names its repo with -C", () => {
	it.each(["execFileSync", "spawnSync"])(
		"fails a %s repo inited and committed through -C with no identity, keyed on the -C target",
		(call) => {
			track(
				"scripts/fixture-x.test.ts",
				`${call}("git", ["-C", repo, "init", "-q"]);\n` +
					`${call}("git", ["-C", repo, "commit", "-qm", "x"]);\n`,
			);
			expectBare("repo");
		},
	);

	it("pairs an init naming its path last with a -C commit, the shape that held the landing queue (#3837)", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", "-b", "main", root]);\n' +
				'execFileSync("git", [\n"-C",\nroot,\n"commit",\n"-q",\n"--allow-empty",\n"-m",\n"init",\n]);\n',
		);
		expectBare("root");
	});

	it("passes where -C config calls set both identity keys", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["-C", sb.repo, "init", "-q"]);\n' +
				'execFileSync("git", ["-C", sb.repo, "config", "user.email", "t@t"]);\n' +
				'execFileSync("git", ["-C", sb.repo, "config", "user.name", "t"]);\n' +
				'execFileSync("git", ["-C", sb.repo, "commit", "-qm", "x"]);\n',
		);
		expect(run().status).toBe(0);
	});

	it("passes a -C commit carrying both identity keys inline", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", root]);\n' +
				'execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"]);\n',
		);
		expect(run().status).toBe(0);
	});

	it("still fails a -C commit carrying only one identity key inline", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", root]);\n' +
				'execFileSync("git", ["-C", root, "-c", "user.email=t@t", "commit", "-qm", "x"]);\n',
		);
		expectBare("root");
	});

	it("keeps the -C key where an inline config comes first", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", root]);\n' +
				'execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", root, "commit", "-qm", "x"]);\n',
		);
		expectBare("root");
	});

	it("names only the bare repo of two -C repos", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["-C", a, "init"]);\n' +
				'execFileSync("git", ["-C", a, "config", "user.email", "t@t"]);\n' +
				'execFileSync("git", ["-C", a, "config", "user.name", "t"]);\n' +
				'execFileSync("git", ["-C", a, "commit", "-qm", "x"]);\n' +
				'execFileSync("git", ["-C", b, "init"]);\n' +
				'execFileSync("git", ["-C", b, "commit", "-qm", "y"]);\n',
		);
		expectBare("b");
	});

	it("keys on -C over a cwd in the same call", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["-C", repo, "init"], { cwd: base });\n' +
				'execFileSync("git", ["-C", repo, "commit", "-qm", "x"], { cwd: base });\n',
		);
		expectBare("repo");
	});

	it("passes an init-only -C repo", () => {
		track(
			"scripts/fixture-x.test.ts",
			'spawnSync("git", ["-C", repo, "init", "-q"]);\n',
		);
		expect(run().status).toBe(0);
	});
});

describe("an init that names its path as its last argument", () => {
	it("pairs with a commit whose cwd is that path", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", repo]);\n' +
				'execFileSync("git", ["commit", "-qm", "x"], { cwd: repo });\n',
		);
		expectBare("repo");
	});

	it("still pairs with a closed-over wrapper's commit, which names no repo", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", dir]);\ngit("commit", "-qm", "x");\n',
		);
		expectBare("__default__");
	});

	it("does not read a commit's last argument as its repo", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["init", "-q", msg]);\n' +
				'execFileSync("git", ["commit", "-qm", msg], { cwd: other });\n',
		);
		expect(run().status).toBe(0);
	});
});

describe("a repo made by git clone (#8125)", () => {
	it("fails a clone committed in with no identity, keyed on the clone's target", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(root, "clone", "-q", bare, clone);\n' +
				'git(clone, "commit", "-qm", "x");\n',
		);
		expectBare("clone");
	});

	it("passes a clone given identity by -c after the clone verb", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(root, "clone", "-c", "user.email=t@t", "-c", "user.name=t", "-q", bare, clone);\n' +
				'git(clone, "commit", "-qm", "x");\n',
		);
		expect(run().status).toBe(0);
	});

	it("fails a clone whose -c identity sits before the verb, which sets it for the clone command alone", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(root, "-c", "user.email=t@t", "-c", "user.name=t", "clone", "-q", bare, clone);\n' +
				'git(clone, "commit", "-qm", "x");\n',
		);
		expectBare("clone");
	});

	it("passes a clone given identity by a later config pair", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(root, "clone", "-q", bare, clone);\n' +
				'git(clone, "config", "user.email", "t@t");\n' +
				'git(clone, "config", "user.name", "t");\n' +
				'git(clone, "commit", "-qm", "x");\n',
		);
		expect(run().status).toBe(0);
	});

	it("keys an execFileSync clone on its last argument, not its cwd", () => {
		track(
			"scripts/fixture-x.test.ts",
			'execFileSync("git", ["clone", "-q", origin, work], { cwd: base });\n' +
				'execFileSync("git", ["-C", work, "commit", "-qm", "x"]);\n' +
				'execFileSync("git", ["-C", base, "commit", "-qm", "y"]);\n',
		);
		expectBare("work");
	});

	it("fails a clone through a wrapper that takes its arguments as an array", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(dir, ["clone", "-q", bare, clone]);\n' +
				'git(clone, ["commit", "-qm", "x"]);\n',
		);
		expectBare("clone");
	});
});

describe("identity given by the setIdentity helper (#8125)", () => {
	it("passes a repo handed to setIdentity", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(d, "init", "-q");\nsetIdentity(d);\ngit(d, "commit", "-qm", "x");\n',
		);
		expect(run().status).toBe(0);
	});

	it("still fails a repo when setIdentity is handed another one", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git(d, "init", "-q");\nsetIdentity(other);\ngit(d, "commit", "-qm", "x");\n',
		);
		expectBare("d");
	});
});

describe("identity carried by the wrapper that commits", () => {
	it("passes a wrapper whose git call carries both -c identity keys", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const gitIn = (cwd: string, args: string[]) =>\n" +
				'\texecFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd });\n' +
				'gitIn(dir, ["init", "-q"]);\ngitIn(dir, ["commit", "-qm", "x"]);\n',
		);
		expect(run().status).toBe(0);
	});

	it("passes a block-bodied wrapper reached through another, whose env sets the author and committer", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const gitEnv = {\n\tGIT_AUTHOR_NAME: 't',\n\tGIT_AUTHOR_EMAIL: 't@t',\n" +
				"\tGIT_COMMITTER_NAME: 't',\n\tGIT_COMMITTER_EMAIL: 't@t',\n};\n" +
				"function gitIn(cwd: string, args: string[]) {\n" +
				"\tconst out = execFileSync('git', args, { cwd, env: gitEnv });\n" +
				"\treturn out;\n}\n" +
				"const git = (args: string[]) => gitIn(repo, args);\n" +
				'gitIn(repo, ["init", "-q"]);\ngit(["commit", "-qm", "x"]);\n',
		);
		expect(run().status).toBe(0);
	});

	it("still fails a wrapper whose env sets the author alone, as the committer is then unknown", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const gitIn = (cwd: string, args: string[]) =>\n" +
				"\texecFileSync('git', args, { cwd, env: { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t' } });\n" +
				'gitIn(dir, ["init", "-q"]);\ngitIn(dir, ["commit", "-qm", "x"]);\n',
		);
		expectBare("dir");
	});

	it("still fails where one of two same-named wrappers carries no identity", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const gitIn = (cwd: string, args: string[]) =>\n" +
				'\texecFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd });\n' +
				"{\n\tconst gitIn = (cwd: string, args: string[]) => execFileSync('git', args, { cwd });\n}\n" +
				'gitIn(dir, ["init", "-q"]);\ngitIn(dir, ["commit", "-qm", "x"]);\n',
		);
		expectBare("dir");
	});

	it("does not let a function declaration's body run on into the identity-carrying definition after it", () => {
		track(
			"scripts/fixture-x.test.ts",
			"function git(cwd: string, ...a: string[]) {\n\treturn execFileSync('git', a, { cwd });\n}\n" +
				"const seed = (d: string) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit'], { cwd: d });\n" +
				'git(work, "init", "-q");\ngit(work, "commit", "-qm", "x");\n',
		);
		expectBare("work");
	});

	it("does not read a commit message as a call to an identity-carrying definition of that name", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const seed = (d: string) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'status'], { cwd: d });\n" +
				'git(work, "init", "-q");\ngit(work, "commit", "-qm", "seed");\n',
		);
		expectBare("work");
	});

	it("does not credit a clone with the identity of the repo it was cloned from", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const seeded = (d: string) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'status'], { cwd: d });\n" +
				"const origin = seeded(tmp);\n" +
				'const work = path.join(tmp, "work", path.basename(origin));\n' +
				'git(tmp, "clone", "-q", origin, work);\ngit(work, "commit", "-qm", "x");\n',
		);
		expectBare("work");
	});
});

describe("a commit message that reads like a call site", () => {
	it("does not mistake a JSON test payload's embedded command string for a real init", () => {
		track(
			"scripts/fixture-x.test.ts",
			"const payload = { command: 'git commit -m \"init\"' };\n",
		);
		const r = run();
		expect(r.status).toBe(0);
	});
});

describe("scope and reporting", () => {
	it("passes an empty tree", () => {
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK:");
	});

	it("counts every raw-init/raw-commit file as scanned, not only the faulted ones", () => {
		track(
			"scripts/fixture-clean.test.ts",
			'git("init", "-q");\n' +
				'git("config", "user.email", "test@example.com");\n' +
				'git("config", "user.name", "test");\n' +
				'git("commit", "-qm", "seed");\n',
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/^OK: 1 of \d+ scripts\/ test files/);
	});

	it("reports JSON with the finding's file and repo keys", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("init", "-q");\ngit("commit", "-qm", "seed");\n',
		);
		const r = run("--json");
		const j = r.json();
		expect(j.outcome).toBe("FAIL");
		expect(j.findings[0].file).toBe("scripts/fixture-x.test.ts");
		expect(j.findings[0].repos).toContain("__default__");
	});

	it("--warn caps a FAIL to WARN and exit 0", () => {
		track(
			"scripts/fixture-x.test.ts",
			'git("init", "-q");\ngit("commit", "-qm", "seed");\n',
		);
		const r = run("--warn");
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
	});
});
