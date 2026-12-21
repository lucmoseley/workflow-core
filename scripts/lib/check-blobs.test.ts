// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	identityRepo,
	LIB,
	REPO,
	registerScratchDir,
} from "./check-testkit.ts";
import { keptSpawn } from "./kept-spawn.js";
import { copyRequireClosure } from "./require-closure-testkit.ts";
import { runInProcess } from "./run-in-process.js";

registerScratchDir();

describe("--against with the blobs materialisation", () => {
	const gitRepo = (prefix: string) => {
		const root = identityRepo.instantiate(
			fs.mkdtempSync(path.join(dir, prefix)),
			"configured",
		);
		const git = (...args: string[]) =>
			spawnSync("git", args, { cwd: root, encoding: "utf8" });
		return { root, git };
	};

	const blobRepo = (spec: string) => {
		const { root, git } = gitRepo("blobrepo-");
		fs.writeFileSync(
			path.join(root, "fixture-check.js"),
			`const fs = require("node:fs");
const p = require("node:path");
const { runCheck } = require(${JSON.stringify(LIB)});
const walk = (d, base) => {
  let out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const at = p.join(d, e.name);
    out = out.concat(e.isDirectory() ? walk(at, base) : [p.relative(base, at)]);
  }
  return out.sort();
};
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--against <rev>]",
  valueFlags: ["--root"],
  ${spec}
  run(ctx) {
    const root = ctx.value("--root", process.cwd());
    const seen = walk(root, root);
    ctx.say("SAW=" + JSON.stringify(seen));
    ctx.say("ARGS=" + JSON.stringify(ctx.args));
    for (const rel of seen) {
      const stat = fs.lstatSync(p.join(root, rel));
      if (stat.isSymbolicLink()) ctx.say("LINK=" + rel);
    }
    const bad = seen.filter((f) => f.startsWith("wanted/") &&
      fs.readFileSync(p.join(root, f), "utf8").includes("TELL"));
    for (const f of bad) ctx.fail("F", f, { file: f });
    return { noun: "faults", data: { seen } };
  },
});
`,
		);
		return { root, git };
	};

	const blobSpec = `
  against: {
    profile: "guard-test-isolation",
    materialise: "blobs",
    pathspecs: (ctx) => (ctx.args.length ? ctx.args : ["wanted"]),
  },`;

	const seed = (root: string, git: (...a: string[]) => unknown) => {
		fs.mkdirSync(path.join(root, "wanted"), { recursive: true });
		fs.mkdirSync(path.join(root, "elsewhere"), { recursive: true });
		fs.writeFileSync(path.join(root, "wanted", "a.txt"), "fine\n");
		fs.writeFileSync(
			path.join(root, "elsewhere", "huge.txt"),
			"x".repeat(4096),
		);
		git("add", "-A");
		git("commit", "-qm", "seed");
	};

	const gateBlobs = (root: string, args: string[] = ["--against", "HEAD"]) => {
		const r = keptSpawn("fd").spawnSync(
			"node",
			[path.join(root, "fixture-check.js"), ...args],
			{
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, GITHUB_ACTIONS: "" },
			},
		);
		return {
			status: r.status ?? -1,
			out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
		};
	};

	it("fetches the pathspec's paths and nothing else", () => {
		const { root, git } = blobRepo(blobSpec);
		seed(root, git);
		const r = gateBlobs(root);
		expect(r.status).toBe(0);
		expect(r.out).toContain('SAW=["wanted/a.txt"]');
		expect(r.out).not.toContain("elsewhere");
	});

	it("is BROKEN when git lists a blob it will not then return", () => {
		const { root, git } = blobRepo(blobSpec);
		seed(root, git);
		const real = String(
			execFileSync("git", ["rev-parse", "HEAD:wanted/a.txt"], {
				cwd: root,
				encoding: "utf8",
			}),
		).trim();
		const sub = String(
			execFileSync("git", ["mktree", "--missing"], {
				cwd: root,
				encoding: "utf8",
				input:
					"100644 blob 0000000000000000000000000000000000000001\tghost.txt\n" +
					`100644 blob ${real}\ta.txt\n`,
			}),
		).trim();
		const top = String(
			execFileSync("git", ["mktree", "--missing"], {
				cwd: root,
				encoding: "utf8",
				input: `040000 tree ${sub}\twanted\n`,
			}),
		).trim();
		const commit = String(
			execFileSync("git", ["commit-tree", top, "-p", "HEAD", "-m", "ghost"], {
				cwd: root,
				encoding: "utf8",
			}),
		).trim();
		fs.writeFileSync(path.join(root, "wanted", "b.txt"), "TELL\n");
		git("add", "-A");
		const r = gateBlobs(root, ["--against", commit]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("wanted/ghost.txt");
	});

	it("refuses a commit that adds a fault inside the pathspec, naming the file", () => {
		const { root, git } = blobRepo(blobSpec);
		seed(root, git);
		fs.writeFileSync(path.join(root, "wanted", "b.txt"), "TELL\n");
		git("add", "-A");
		const r = gateBlobs(root);
		expect(r.status).toBe(1);
		expect(r.out).toContain("wanted/b.txt");
	});

	it("writes a symlink back as a symlink, not as its target's text", () => {
		const { root, git } = blobRepo(blobSpec);
		fs.mkdirSync(path.join(root, "wanted"), { recursive: true });
		fs.writeFileSync(path.join(root, "wanted", "real.txt"), "fine\n");
		fs.symlinkSync("real.txt", path.join(root, "wanted", "link.txt"));
		git("add", "-A");
		git("commit", "-qm", "seed");
		const r = gateBlobs(root);
		expect(r.out).toContain("LINK=wanted/link.txt");
	});

	it("carries the caller's positionals into the pathspec and the re-exec", () => {
		const { root, git } = blobRepo(blobSpec);
		seed(root, git);
		const r = gateBlobs(root, ["elsewhere", "--against", "HEAD"]);
		expect(r.out).toContain("elsewhere/huge.txt");
		expect(r.out).not.toContain("wanted/a.txt");
		expect(r.out).toContain('ARGS=["elsewhere"]');
	});

	it("is BROKEN when the spec names no pathspec at all", () => {
		const { root, git } = blobRepo(`
  against: {
    profile: "guard-test-isolation",
    materialise: "blobs",
    pathspecs: () => [],
  },`);
		seed(root, git);
		const r = gateBlobs(root);
		expect(r.status).toBe(2);
		expect(r.out).toContain("named no pathspec");
	});

	const noteSpec = `
  against: {
    profile: "context-budget",
    materialise: "blobs",
    baseline: "always",
    pathspecs: () => ["wanted"],
  },`;

	const noteRepo = () => {
		const { root, git } = gitRepo("noterepo-");
		fs.writeFileSync(
			path.join(root, "fixture-check.js"),
			`const fs = require("node:fs");
const p = require("node:path");
const { runCheck } = require(${JSON.stringify(LIB)});
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--against <rev>]",
  valueFlags: ["--root"],
  ${noteSpec}
  run(ctx) {
    const root = ctx.value("--root", process.cwd());
    const bytes = fs.readFileSync(p.join(root, "wanted", "a.txt"), "utf8").length;
    return { noun: "x", data: { admissibility: [{ surface: "s", bytes,
      message: "GREW-NOTE" }] } };
  },
});
`,
		);
		fs.mkdirSync(path.join(root, "wanted"), { recursive: true });
		fs.writeFileSync(path.join(root, "wanted", "a.txt"), "aa");
		git("add", "-A");
		git("commit", "-qm", "seed");
		return { root, git };
	};

	const runNote = (root: string) =>
		runInProcess(path.join(root, "fixture-check.js"), ["--against", "HEAD"], {
			cwd: root,
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});

	it("reads the baseline on a clean index and reports what grew, without gating", () => {
		const { root, git } = noteRepo();
		fs.writeFileSync(path.join(root, "wanted", "a.txt"), "aaaa");
		git("add", "-A");
		const r = runNote(root);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain("GREW-NOTE");
	});

	it("says nothing where the same reading did not grow", () => {
		const { root, git } = noteRepo();
		fs.writeFileSync(path.join(root, "wanted", "a.txt"), "a");
		git("add", "-A");
		const r = runNote(root);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).not.toContain("GREW-NOTE");
	});

	const shapeRepo = (baselineCode: string) => {
		const { root, git } = gitRepo("shaperepo-");
		const put = (rel: string, text: string) => {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), text);
		};
		put(
			"scripts/fixture-check.js",
			`const p = require("node:path");
const { runCheck } = require("./lib/check.js");
const { name } = require("./lib/shape.js");
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--against <rev>]",
  valueFlags: ["--root"],
  against: {
    profile: "guard-test-isolation",
    materialise: "blobs",
    baseline: "always",
    pathspecs: () => ["wanted"],
    ${baselineCode}
  },
  run(ctx) {
    const mod = require(p.join(ctx.value("--root", process.cwd()), "wanted", "mod.js"));
    if (!(name in mod)) ctx.broken("the module has no " + name);
    return { okLine: "ROOT=" + process.env.WFC_SCRIPT_ROOT };
  },
});
`,
		);
		copyRequireClosure(root, REPO, ["scripts/lib/check.js"]);
		put("scripts/lib/old.js", 'module.exports = "a";\n');
		put(
			"scripts/lib/shape.js",
			'module.exports = { name: require("./old.js") };\n',
		);
		put("wanted/mod.js", "module.exports = { a: 1 };\n");
		git("add", "-A");
		git("commit", "-qm", "seed");
		fs.rmSync(path.join(root, "scripts", "lib", "old.js"));
		put("scripts/lib/shape.js", 'module.exports = { name: "b" };\n');
		put("wanted/mod.js", "module.exports = { b: 1 };\n");
		git("add", "-A");
		const r = runInProcess(
			path.join(root, "scripts", "fixture-check.js"),
			["--against", "HEAD", "--json"],
			{ cwd: root, env: { ...process.env, GITHUB_ACTIONS: "" } },
		);
		return {
			root,
			status: r.status,
			out: `${r.stdout}${r.stderr}`,
			stdout: r.stdout,
		};
	};

	it("reads a baseline in the old shape with the baseline's own checker", () => {
		const { root, status, stdout } = shapeRepo('baselineCode: "rev",');
		expect(status).toBe(0);
		expect(JSON.parse(stdout).baselineSummary).toBe(`OK: ROOT=${root}`);
	});

	it("reads it BROKEN with the working checker, the gap #5178 closed", () => {
		const { status, out } = shapeRepo("");
		expect(status).toBe(2);
		expect(out).toContain("the module has no b");
	});
});
