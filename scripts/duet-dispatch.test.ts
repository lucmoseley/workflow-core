// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { GH_LOGGED_OUT_STDERR, stubGhScript } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "duet-dispatch.mts");

let dir: string;
let clone: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const run = (args: string[], env: Record<string, string> = {}) => {
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, ...args],
		{
			cwd: clone,
			encoding: "utf8",
			env: { ...process.env, CLAUDE_PROJECT_DIR: clone, ...env },
		},
	);
	return {
		status: r.status,
		stdout: String(r.stdout),
		stderr: String(r.stderr),
	};
};
const logQueueRow = (event: string, ref: string, sha: string) => {
	const markers = path.join(clone, ".claude", "tmp", "markers");
	fs.mkdirSync(markers, { recursive: true });
	fs.appendFileSync(
		path.join(markers, ".queue-log.jsonl"),
		`${JSON.stringify({ at: new Date().toISOString(), event, ref, sha })}\n`,
	);
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "duet-dispatch-"));
	const remote = path.join(dir, "remote.git");
	clone = path.join(dir, "clone");
	git(dir, "init", "-q", "--bare", "-b", "main", remote);
	git(dir, "init", "-q", "-b", "main", clone);
	git(clone, "remote", "add", "origin", remote);
	git(
		clone,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"seed",
	);
	git(clone, "push", "-q", "origin", "main");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("status — the gate check a handed-off ticket carries", () => {
	it("prints unmet and queued while the thread's ref waits on the remote", () => {
		const sha = git(clone, "rev-parse", "HEAD");
		git(clone, "push", "-q", "origin", "HEAD:refs/heads/queue/duet-7830");
		const r = run(["status", "7830"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(
			`unmet: queue/duet-7830 queued at ${sha.slice(0, 9)}\n`,
		);
	});

	it("prints met and landed once the lander logged the land and removed the ref, one line per ticket", () => {
		const sha = git(clone, "rev-parse", "HEAD");
		logQueueRow("land", "refs/heads/queue/duet-7830", sha);
		const r = run(["status", "7830", "7819"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(
			`met: queue/duet-7830 landed at ${sha.slice(0, 9)}\nunmet: queue/duet-7819 not pushed\n`,
		);
	});

	it("prints met and dropped for a ref the lander moved to dropped/", () => {
		const sha = git(clone, "rev-parse", "HEAD");
		git(clone, "push", "-q", "origin", "HEAD:refs/heads/dropped/duet-7830");
		const r = run(["status", "7830"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(
			`met: queue/duet-7830 dropped to dropped/duet-7830 at ${sha.slice(0, 9)}\n`,
		);
	});

	it("prints unmet naming the fault and exits 1 where the remote cannot be read", () => {
		git(clone, "remote", "set-url", "origin", path.join(dir, "missing.git"));
		const r = run(["status", "7830"]);
		expect(r.status).toBe(1);
		expect(r.stdout).toMatch(
			/^unmet: queue\/duet-7830 unread — git ls-remote origin failed: /,
		);
	});

	it("refuses a ticket that is not a number with exit 2, naming it and printing the usage", () => {
		const r = run(["status", "7830x"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("not a ticket number: 7830x");
		expect(r.stderr).toContain("status <ticket>…");
	});
});

describe("status — the lander's keyed drop name", () => {
	it("reads dropped/duet-<n>-<sha9> as dropped", () => {
		const sha = git(clone, "rev-parse", "HEAD");
		git(
			clone,
			"push",
			"-q",
			"origin",
			`HEAD:refs/heads/dropped/duet-7830-${sha.slice(0, 9)}`,
		);
		const r = run(["status", "7830"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(
			`met: queue/duet-7830 dropped to dropped/duet-7830-${sha.slice(0, 9)} at ${sha.slice(0, 9)}\n`,
		);
	});
});

describe("pick", () => {
	const pickOne = (number: number, title: string, body: string) => {
		fs.mkdirSync(path.join(clone, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(clone, ".claude", "guard-registry-anchors.json"),
			"{}",
		);
		git(clone, "add", ".");
		const frontier = JSON.stringify({
			frontier: [{ number, title, takes: ["implement"] }],
			bodiesDumped: { dir: "d", count: 1, error: null },
		});
		const node = writeFakeBin(
			path.join(dir, "bin"),
			"node",
			`for a; do last=$a; done\nprintf '%s' ${shellQuote(body)} > "$last/${number}.md"\nprintf '%s' ${shellQuote(frontier)}`,
		);
		const gh = stubGhScript(dir, "#!/bin/sh\nprintf '%s' '[[]]'\n");
		return run(["pick"], { ...gh.env, WFC_NODE: node });
	};

	it("lists a frontier ticket naming a tracked, unreached scripts/ file as eligible", () => {
		fs.mkdirSync(path.join(clone, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(clone, "scripts", "a.js"), "");
		const r = pickOne(7830, "Fix a", "Paths: scripts/a.js\n");
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(
			"ELIGIBLE (1; taking 1, the cap is 13 a day per account)\n  #7830  Fix a\n      scripts/a.js",
		);
	});

	it("skips a Paths: none ticket as changing no tracked file", () => {
		const r = pickOne(7944, "Measure a", "Paths: none\n");
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(
			"SKIPPED (1)\n  #7944  changes no tracked file\n",
		);
	});

	it("refuses a --limit that is not a whole number above 0 with exit 2, printing the usage", () => {
		const r = run(["pick", "--limit", "0"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--limit takes a whole number above 0");
		expect(r.stderr).toContain("pick [--limit <n>]");
	});
});

describe("message", () => {
	it("reads each ticket through gh and prints the one-line message", () => {
		const { env } = stubGhScript(
			dir,
			`#!/bin/sh\nprintf '%s' '{"title":"Fix a","body":"Paths: scripts/a.js"}'\n`,
		);
		const r = run(["message", "7830"], env);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(
			"=== TICKET 7830: Fix a — Paths: scripts/a.js\n",
		);
	});

	it("prints gh's fault and exits 1 where gh fails", () => {
		const { env } = stubGhScript(dir, "", { failing: true });
		const r = run(["message", "7830"], env);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/^duet-dispatch: /);
		expect(r.stderr).toContain(GH_LOGGED_OUT_STDERR.trim().split("\n")[0]);
	});
});

describe("gate", () => {
	it("prints the Gated on line whose check is this program's status, and its basis", () => {
		const r = run(["gate", "7830"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("duet-dispatch.mts status 7830` — abandon if:");
		expect(r.stdout).toContain("**Gate basis:**");
	});
});

describe("cost", () => {
	it("exits 1 naming a transcript that is not there", () => {
		const r = run(["cost", "gone.jsonl"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toBe("duet-dispatch: no transcript at gone.jsonl\n");
	});

	it("prices each transcript and their total", () => {
		for (const name of ["a.jsonl", "b.jsonl"])
			fs.writeFileSync(
				path.join(clone, name),
				`${JSON.stringify({
					type: "assistant",
					requestId: name,
					message: {
						model: "claude-sonnet-5",
						usage: { input_tokens: 1_000_000, output_tokens: 0 },
					},
				})}\n`,
			);
		const r = run(["cost", "a.jsonl", "b.jsonl"]);
		expect(r.status).toBe(0);
		const [a, b, total] = [...r.stdout.matchAll(/^\$(\d+\.\d\d)/gm)].map((m) =>
			Number(m[1]),
		);
		expect(a).toBeGreaterThan(0);
		expect(b).toBe(a);
		expect(total).toBeCloseTo(Number(a) * 2);
	});
});
