// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAIN_SCRIPTS } from "./lib/core-hooks-testkit.ts";
import { LINKS_GRAPHQL_FAKE } from "./lib/gh-fake.ts";
import { installGhServer, stubGhScript } from "./lib/gh-stub.ts";
import { initGitRepo } from "./lib/git-fixture.ts";
import { buildMigrationNote } from "./lib/release-walk-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "release-plugin.js");
const PLUGIN_ROOT = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

let dir: string;
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
};
const landed = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
const priorRelease = (tag: string) =>
	git("tag", "-a", tag, "-m", "prior release", "HEAD");
const run = (
	env: NodeJS.ProcessEnv = {},
	{ onMain = true, args = [] as string[] } = {},
) => {
	if (onMain) landed();
	return runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: dir,
			...env,
		},
	});
};
const dryRunAdopter = (adopter: string, env: NodeJS.ProcessEnv = {}) =>
	run(env, { args: ["--dry-run-adopter", adopter] });
const manifests = (version: string, ref: string) => {
	write(".claude-plugin/plugin.json", JSON.stringify({ name: "p", version }));
	write(
		".claude-plugin/marketplace.json",
		JSON.stringify({
			plugins: [
				{ name: "other", source: { source: "url", ref: `v${version}` } },
				{ name: "p", source: { source: "url", ref } },
			],
		}),
	);
};

beforeEach(() => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-release-"));
	dir = path.join(tmp, "repo");
	fs.mkdirSync(path.join(tmp, "no-hooks"));
	initGitRepo(dir, path.join(tmp, "no-hooks"));
	manifests("2.3.4", "v2.3.4");
	write("package.json", "{}");
	write("scripts/guard.sh", "#!/bin/sh\nexit 0\n");
	fs.chmodSync(path.join(dir, "scripts/guard.sh"), 0o755);
	write("scripts/guard.test.ts", "");
	write(".claude/skills/s/SKILL.md", "run `scripts/guard.sh`\n");
	write(
		"self-plugin/hooks/hooks.json",
		JSON.stringify({
			hooks: {
				Stop: [
					{
						hooks: [
							{
								type: "command",
								command: `${MAIN_SCRIPTS}guard.sh`,
							},
						],
					},
				],
			},
		}),
	);
	git("add", "--all");
	git("commit", "-qm", "fixture");
});
afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

describe("release-plugin", () => {
	it("refuses a HEAD origin/main does not hold, tagging nothing (#2408)", () => {
		landed();
		write("later.txt", "queued on landing\n");
		git("add", "--all");
		git("commit", "-qm", "unlanded");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("HEAD is not on origin/main");
		expect(git("tag", "--list")).toBe("");
	});

	it("tags the version on a commit holding the tree rendered from HEAD", () => {
		const head = git("rev-parse", "HEAD");

		const r = run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("git push origin v2.3.4");

		expect(git("ls-tree", "-r", "--name-only", "v2.3.4").split("\n")).toEqual([
			".claude-plugin/marketplace.json",
			".claude-plugin/plugin.json",
			".claude/skills/s/SKILL.md",
			"engines.json",
			"hooks/hooks.json",
			"scripts/guard.sh",
		]);
		expect(
			JSON.parse(git("show", "v2.3.4:.claude-plugin/plugin.json")).version,
		).toBe("2.3.4");
		const shippedMarketplace = JSON.parse(
			git("show", "v2.3.4:.claude-plugin/marketplace.json"),
		);
		expect(
			shippedMarketplace.plugins.find((p: { name: string }) => p.name === "p")
				.source.ref,
		).toBe("v2.3.4");
		expect(git("show", "v2.3.4:.claude/skills/s/SKILL.md")).toBe(
			`run \`${PLUGIN_ROOT}/scripts/guard.sh\``,
		);
		expect(git("ls-tree", "v2.3.4", "scripts/guard.sh")).toMatch(/^100755 /);
		expect(git("log", "--format=%B", "-1", "v2.3.4^{commit}")).toContain(head);
		expect(git("rev-parse", "HEAD")).toBe(head);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("releases the linked worktree it runs in, never its main checkout's dirty tree (#2412)", () => {
		landed();
		const wt = path.join(path.dirname(dir), "wt");
		git("worktree", "add", "-q", "--detach", wt);
		write("stray.txt", "a neighbour's scratch\n");
		const r = runInProcess(SCRIPT, [], {
			cwd: wt,
			env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(git("tag", "--list")).toBe("v2.3.4");
	});

	it("refuses while migrations/hold.txt stands at HEAD, quoting it and tagging nothing (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(r.stderr).toContain("Held until the rollout ships.");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a commit from before the hold while origin/main carries it (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		landed();
		git("checkout", "-q", "--detach", "HEAD~1");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a version already tagged, naming the tag", () => {
		expect(run().status).toBe(0);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/tag v2\.3\.4 already exists/);
	});

	it("refuses where the marketplace pins another ref, naming both refs and tagging nothing", () => {
		manifests("2.3.5", "v2.3.4");
		git("commit", "-qam", "bump without the pin");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/pins p to v2\.3\.4, not v2\.3\.5/);
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a dirty working tree, tagging nothing", () => {
		write(".claude/skills/s/SKILL.md", "an uncommitted edit\n");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/working tree is dirty/);
		expect(git("tag", "--list")).toBe("");
	});

	describe("the standards base's line pins (#961)", () => {
		const base = (body: string) => {
			write("docs/code-standards-base.md", body);
			git("add", "--all");
			git("commit", "-qm", "write a base");
		};

		it("refuses a base line pin into each kind of file the release leaves behind, naming every pin", () => {
			write("scripts/release-plugin.js", "a\nb\nc\n");
			write("scripts/fixtures/case.json", "{}\n");
			write("lib/core-only.js", "a\nb\n");
			base(
				[
					"# Base",
					"",
					"Left behind — `scripts/release-plugin.js:2-3`.",
					"A test — `scripts/guard.test.ts:1`.",
					"A fixture — `scripts/fixtures/case.json:1`.",
					"Never copied — `lib/core-only.js:2`.",
					"Absent — `scripts/gone.js:1`.",
					"No path on its line — `:4`.",
					"Shipped — `scripts/guard.sh:2`.",
					"",
				].join("\n"),
			);

			const r = run();
			expect(r.status).toBe(1);
			for (const pin of [
				"`scripts/release-plugin.js:2-3` (line 3)",
				"`scripts/guard.test.ts:1` (line 4)",
				"`scripts/fixtures/case.json:1` (line 5)",
				"`lib/core-only.js:2` (line 6)",
				"`scripts/gone.js:1` (line 7)",
				"`:4` (line 8)",
			]) {
				expect(r.stderr).toContain(pin);
			}
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(r.stderr).toMatch(/write the example into the text/);
			expect(git("tag", "--list")).toBe("");
		});

		it("refuses a base line pin into a directory, which opens no line, saying why (#1259)", () => {
			base("A directory — `scripts:1`.\nShipped — `scripts/guard.sh:2`.\n");
			const r = run();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"`scripts:1` (line 1), as no file opens at scripts",
			);
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(git("tag", "--list")).toBe("");
		});

		it("passes a base whose every line pin is into a shipped file", () => {
			base(
				"Shipped — `scripts/guard.sh:2` and `.claude/skills/s/SKILL.md:1`.\n",
			);
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});

		it("releases a tree with no base, refusing nothing", () => {
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});
	});

	it("refuses a red core where commands.test is declared, saying why", () => {
		write(
			".claude/workflow-core.json",
			JSON.stringify({
				founder: "F",
				commands: { test: "echo 3 tests failed; exit 1" },
			}),
		);
		git("add", "--all");
		git("commit", "-qm", "declare a failing test command");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/the core's suite failed.*\n3 tests failed/);
		expect(git("tag", "--list")).toBe("");
	});

	it("skips the red-core check where commands.test is undeclared", () => {
		expect(run().status).toBe(0);
	});

	it("runs the core's suite and a note's Verify under one throwaway CLAUDE_CONFIG_DIR, not the caller's own (#135)", () => {
		const foundersConfigRoot = fs.mkdtempSync(
			path.join(os.tmpdir(), "founder-claude-config-"),
		);
		try {
			const foundersConfig = path.join(foundersConfigRoot, ".claude");
			write(
				".claude/workflow-core.json",
				JSON.stringify({
					founder: "F",
					commands: {
						test: 'echo "$CLAUDE_CONFIG_DIR" > core-config-dir.txt',
					},
				}),
			);
			priorRelease("v1.0.0");
			manifests("2.0.0", "v2.0.0");
			write(
				"migrations/v2.0.0.md",
				buildMigrationNote('echo "$CLAUDE_CONFIG_DIR" > note-config-dir.txt'),
			);
			git("add", "--all");
			git("commit", "-qm", "capture CLAUDE_CONFIG_DIR at verify time");

			const r = run({ CLAUDE_CONFIG_DIR: foundersConfig });
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			const coreSeen = fs
				.readFileSync(path.join(dir, "core-config-dir.txt"), "utf8")
				.trim();
			const noteSeen = fs
				.readFileSync(path.join(dir, "note-config-dir.txt"), "utf8")
				.trim();
			expect(coreSeen).not.toBe(foundersConfig);
			expect(noteSeen).not.toBe(foundersConfig);
			expect(coreSeen).toBe(noteSeen);
		} finally {
			fs.rmSync(foundersConfigRoot, { recursive: true, force: true });
		}
	});

	it("refuses a major bump with no migrations note, naming the note it expects", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		git("add", "--all");
		git("commit", "-qm", "bump to a major with no note");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/2\.0\.0 is a major bump over v1\.0\.0 and ships no migrations\/v2\.0\.0\.md/,
		);
	});

	it("refuses a cut below the newest migration note, naming the release that note describes (#5276)", () => {
		priorRelease("v2.3.3");
		write("migrations/v2.5.0.md", buildMigrationNote("true"));
		git("add", "--all");
		git("commit", "-qm", "a note for a later release");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/migrations\/v2\.5\.0\.md is ahead of v2\.3\.4 — cut v2\.5\.0/,
		);
		expect(git("tag", "--list", "v2.3.4")).toBe("");
	});

	it("refuses a minor cut that drops a helper-surface export the last release listed, naming the file and export and tagging nothing (#463)", () => {
		const surface = (names: string[]) =>
			write(
				"scripts/lib/helper-surface.json",
				JSON.stringify({ entryPoints: { "scripts/lib/h.js": names } }),
			);
		surface(["kept", "dropped"]);
		git("add", "--all");
		git("commit", "-qm", "declare a surface");
		priorRelease("v2.3.3");
		surface(["kept"]);
		git("add", "--all");
		git("commit", "-qm", "drop an export on a minor bump");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/helper surface breaks its contract — scripts\/lib\/h\.js no longer lists dropped, and v2\.3\.4 is not a major bump over v2\.3\.3/,
		);
		expect(git("tag", "--list", "v2.3.4")).toBe("");
	});

	it("refuses a malformed note, naming it", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			"# v2.0.0\n\n## What changed\n\nonly one section\n",
		);
		git("add", "--all");
		git("commit", "-qm", "bump with a malformed note");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/migrations\/v2\.0\.0\.md is malformed/);
	});

	it("refuses a note whose manual step carries no type, naming the bullet (#246)", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			buildMigrationNote("true").replace(
				"- [notice] none",
				"- [ ] undo the thing by hand",
			),
		);
		git("add", "--all");
		git("commit", "-qm", "bump with an untyped manual step");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/migrations\/v2\.0\.0\.md is malformed/);
		expect(r.stderr).toMatch(/undo the thing by hand/);
	});

	it("refuses where a required note's Verify fails, naming the version and tagging nothing, and passes a note through when it succeeds", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write("migrations/v2.0.0.md", buildMigrationNote("exit 1"));
		git("add", "--all");
		git("commit", "-qm", "bump with a note whose Verify fails");
		const failing = run();
		expect(failing.status).toBe(1);
		expect(failing.stderr).toMatch(/v2\.0\.0's note Verify failed/);
		expect(git("tag", "--list", "v2.0.0")).toBe("");

		write(
			"migrations/v2.0.0.md",
			fs
				.readFileSync(path.join(dir, "migrations/v2.0.0.md"), "utf8")
				.replace("exit 1", "true"),
		);
		git("commit", "-qam", "fix the note's Verify");
		expect(run().status).toBe(0);
		expect(git("tag", "--list", "v2.0.0")).toBe("v2.0.0");
	});

	it("runs a note's Verify with WFC_PLUGIN_ROOT naming the core being released, as the upgrade walk does; the failing-Verify case above is its negative (#8200)", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			buildMigrationNote(
				'test "$(cd "$WFC_PLUGIN_ROOT" && pwd -P)" = "$(pwd -P)"',
			),
		);
		git("add", "--all");
		git("commit", "-qm", "bump with a note whose Verify reads the plugin root");
		const r = run({ WFC_PLUGIN_ROOT: "/no/such/plugin-root" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(git("tag", "--list", "v2.0.0")).toBe("v2.0.0");
	});

	it("skips the dry-run adopter check by default", () => {
		const ok = run();
		expect(ok.status).toBe(0);
		expect(ok.stdout).toContain("adopter walk: SKIPPED");
	});

	it("refuses a --dry-run-adopter path that is not a directory, naming the path (#296)", () => {
		const r = dryRunAdopter("/no/such/adopter");
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/--dry-run-adopter \/no\/such\/adopter is not a directory/,
		);
	});

	const linkReads = installGhServer(
		`${LINKS_GRAPHQL_FAKE}
const fs = require("node:fs");
const a = argv;
const j = a.join(" ");
if (a[1] === "graphql") serveHandlerAnswer(answerLinks(a, () => ({})));
const id = /^repos\\/[^/]+\\/[^/]+\\/issues\\/(\\d+)$/.exec(a[1] ?? "");
if (id && j.endsWith("--jq .id")) { const n = Number(id[1]); out((n === 100 ? 9100 : n * 100) + "\\n"); exit(0); }
const list = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)\\/dependencies\\/blocked_by$/.exec(a[1] ?? "");
const posted = fs.readFileSync(env.GH_LINK_RECORD, "utf8").split("\\n")
	.map((l) => /^api --method POST (repos\\/[^ ]+\\/dependencies\\/blocked_by) -F issue_id=(\\d+)$/.exec(l))
	.filter((m) => m && m[1] === a[1])
	.map((m) => ({ number: m[2] === "9100" && !a[1].includes("/issues/100/") ? 100 : Number(m[2]) / 100, state: "open", repository_url: "https://api.github.com/repos/" + list[1] }));
out(JSON.stringify([posted]));
`,
	);

	const bumpStub = (stubDir: string, record: string, listed = "[]") => {
		const reads = path.join(stubDir, "link-reads");
		fs.writeFileSync(reads, linkReads().script, { mode: 0o755 });
		return stubGhScript(
			stubDir,
			`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(record)}\ncase "$*" in\n  "api graphql "*|*" --jq .id"|*"/dependencies/blocked_by --paginate --slurp") GH_LINK_RECORD=${shellQuote(record)} exec ${shellQuote(reads)} "$@" ;;\n  *"repos/adopter-b/forbidden-repo/issues -f"*) echo "gh: HTTP 403: Resource not accessible" >&2; exit 1 ;;\n  *"repos/adopter-d/numberless-repo/issues -f"*) echo '{"id":9100}' ;;\n  *garbled-repo/issues\\?*) echo "<html>" ;;\n  *"/issues?"*) printf '%s' ${shellQuote(`[${listed}]`)} ;;\n  *"POST repos/"*"/issues -f"*) echo '{"number":100,"id":9100}' ;;\nesac\nexit 0\n`,
		);
	};

	const adopterHome = (repos: (string | null)[]) => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "bump-home-"));
		repos.forEach((tracker, i) => {
			const root = path.join(home, `a${i}`);
			fs.mkdirSync(path.join(root, ".git"), { recursive: true });
			if (tracker === "worktree:") {
				fs.rmdirSync(path.join(root, ".git"));
				fs.writeFileSync(path.join(root, ".git"), "gitdir: elsewhere\n");
			}
			fs.mkdirSync(path.join(root, ".claude"));
			const core = tracker?.startsWith("core:") === true;
			if (core) {
				fs.mkdirSync(path.join(root, ".claude-plugin"));
				fs.writeFileSync(
					path.join(root, ".claude-plugin", "plugin.json"),
					JSON.stringify({ name: "workflow-core" }),
				);
			}
			fs.writeFileSync(
				path.join(root, ".claude", "workflow-core.json"),
				JSON.stringify(
					tracker === null ? {} : { tracker: tracker.replace(/^core:/, "") },
				),
			);
		});
		return home;
	};

	const fileBumps = (gh: string, repos: (string | null)[]) => {
		const home = adopterHome(repos);
		try {
			return runInProcess(SCRIPT, ["--file-bump-issues"], {
				cwd: dir,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					HOME: home,
					WFC_GH: gh,
					WFC_LINK_SLEEP: "0",
				},
			});
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	};

	const withBumpStub = (
		listed: string,
		fn: (gh: string, calls: () => string) => void,
	) => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gh-stub-"));
		const record = path.join(tmp, "calls.jsonl");
		try {
			landed();
			fn(bumpStub(tmp, record, listed).gh, () =>
				fs.readFileSync(record, "utf8"),
			);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	};

	it("files one bump issue per adopter tracker, labelled for /pick-next, urgent and its origin", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["lucmoseley/workflow-core-dryrun-adopter"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"filed bump issues: lucmoseley/workflow-core-dryrun-adopter",
			);
			expect(calls()).toContain(
				"api --method POST repos/lucmoseley/workflow-core-dryrun-adopter/issues",
			);
			expect(calls()).toContain("title=Bump workflow-core to v2.3.4");
			expect(calls()).toContain("run the install commands and the accept");
			expect(calls()).toContain("labels[]=takes:implement");
			expect(calls()).toContain("labels[]=urgent");
			expect(calls()).toContain("labels[]=origin:release-bump");
			expect(calls()).not.toContain("dependencies/blocked_by");
			expect(calls()).not.toContain("issue close");
		}));

	it("files the other trackers' bump issues where one tracker refuses, and reports the retry command (#242)", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, [
				"adopter-a/repo",
				"adopter-b/forbidden-repo",
				"adopter-c/repo",
			]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("git push origin v2.3.4");
			expect(r.stdout).toContain(
				"filed bump issues: adopter-a/repo, adopter-c/repo",
			);
			expect(r.stdout).toContain(
				"adopter-b/forbidden-repo (gh: HTTP 403: Resource not accessible)",
			);
			expect(r.stdout).toContain(
				"retry: gh api --method POST repos/adopter-b/forbidden-repo/issues",
			);
			expect(calls()).toContain("repos/adopter-c/repo/issues -f");
		}));

	it("reports a created issue gh answers with no number as a failed bump whose retry checks for it before filing it again (#6311; pair: the #242 403 case still retries the write)", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["adopter-d/numberless-repo", "adopter-c/repo"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: adopter-c/repo");
			expect(r.stdout).toContain(
				"adopter-d/numberless-repo (gh's created issue: field number is not a number; the write may have landed, and the steps after it were skipped)\n    retry: gh issue list --repo adopter-d/numberless-repo --label origin:release-bump --search '\"Bump workflow-core to v2.3.4\" in:title'; where it lists none once search has caught up, gh api --method POST repos/adopter-d/numberless-repo/issues",
			);
			expect(r.stdout).not.toContain(
				"retry: gh api --method POST repos/adopter-d/numberless-repo",
			);
		}));

	it("exits 0 where every bump issue files cleanly", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["adopter-a/repo", "adopter-c/repo"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"filed bump issues: adopter-a/repo, adopter-c/repo",
			);
			expect(r.stdout).not.toContain("failed bump issues");
		}));

	const buildBump = (
		number: number,
		tag: string,
		assignees: string[] = [],
	) => ({
		number,
		id: number * 100,
		title: `Bump workflow-core to ${tag}`,
		assignees,
	});

	it("closes each unassigned older bump as a duplicate of the new one, which names them (#5538)", () =>
		withBumpStub(
			JSON.stringify([
				buildBump(91, "v2.3.2"),
				buildBump(92, "v2.3.3"),
				{ ...buildBump(93, "x"), title: "Weekly retro due" },
				{ ...buildBump(94, "v2.3.3"), pull_request: {} },
			]),
			(gh, calls) => {
				const r = fileBumps(gh, ["o/r"]);
				expect(r.stderr).toBe("");
				expect(r.status).toBe(0);
				expect(calls()).toContain(
					"It supersedes #91, #92: the walk runs their notes too.",
				);
				for (const n of [91, 92])
					expect(calls()).toContain(
						`issue close ${n} --repo o/r --duplicate-of 100 --comment Superseded by #100, Bump workflow-core to v2.3.4: its walk runs this note too.`,
					);
				expect(calls()).not.toContain("issue close 93");
				expect(calls()).not.toContain("issue close 94");
				expect(calls()).not.toContain("dependencies/blocked_by");
			},
		));

	it("blocks the new bump on an assigned older one, which may already be walking (#2562)", () =>
		withBumpStub(
			JSON.stringify([buildBump(91, "v2.3.2", ["someone"])]),
			(gh, calls) => {
				const r = fileBumps(gh, ["o/r"]);
				expect(r.status).toBe(0);
				expect(calls()).toContain(
					"api --method POST repos/o/r/issues/100/dependencies/blocked_by -F issue_id=9100",
				);
				expect(calls()).not.toContain("issues/91/dependencies");
				expect(calls()).not.toContain("issue close");
			},
		));

	it("files nothing on a tracker whose open bumps it cannot read, and files the next", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["o/garbled-repo", "o/r"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(r.stdout).toContain(
				"retry: gh api 'repos/o/garbled-repo/issues?state=open&labels=takes:implement&per_page=100'",
			);
			expect(calls()).not.toContain("repos/o/garbled-repo/issues -f");
		}));

	it("files one bump per tracker where two adopter checkouts share it, and none on the core's (#5229)", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["o/r", "O/R", "core:o/core"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(calls().match(/POST repos\/[^ ]+\/issues -f/gi)).toHaveLength(1);
		}));

	it("fails the run where an adopter's tracker will not resolve, and files the rest (#5229)", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, [null, "o/r"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(r.stdout).toMatch(/a0 \(.+\)\n {4}retry: declare "tracker" in /);
		}));

	it("says so where no adopter checkout but the core is found, naming each one left out", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["core:o/core", "worktree:"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(
				/bump issue skipped: .+a1 \(not a main checkout\)\n/,
			);
			expect(r.stdout).toContain(
				"filed bump issues: none, since no adopter checkout other than workflow-core is under",
			);
		}));

	it("reports an unreadable home as a tracker failure after the cut, not a refusal (#242)", () =>
		withBumpStub("[]", (gh) => {
			const r = runInProcess(SCRIPT, ["--file-bump-issues"], {
				cwd: dir,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					HOME: path.join(dir, "no-such-home"),
					WFC_GH: gh,
				},
			});
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("tagged v2.3.4");
			expect(r.stdout).toMatch(/failed bump issues:\n {2}.+no-such-home \(/);
		}));
});
