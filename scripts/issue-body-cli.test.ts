// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { store as arbiter, freshSandbox } from "./lib/arbiter-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import {
	dir,
	gh,
	ib,
	readBody,
	readEdits,
	SCRIPT,
	setUpIssueBody,
	store,
} from "./lib/issue-body-store-testkit.ts";
import { projectDirs } from "./lib/project-dirs.js";
import { readRuleText } from "./lib/rule-text.js";
import { runInProcess } from "./lib/run-in-process.js";
import { buildCall } from "./lib/session-calls-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

setUpIssueBody();

describe("the CLI's argument handling, before any gh call (#920)", () => {
	const cli = (...args: string[]) => {
		const called = path.join(dir, "gh-called");
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				dir,
				`#!/bin/sh\necho "$@" >> ${shellQuote(called)}\nexit 1\n`,
			).gh,
		);
		const r = runInProcess(path.join(__dirname, "issue-body.js"), args, {
			env: process.env,
		});
		return { ...r, ghCalled: fs.existsSync(called) };
	};

	it("prints tick's usage for `tick <n> --help`, exit 0", () => {
		const r = cli("tick", "920", "--help");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^usage: issue-body\.js tick <issue> --match/);
		expect(r.ghCalled).toBe(false);
	});

	it("prints the top-level usage for a bare --help, exit 0", () => {
		const r = cli("--help");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("usage: issue-body.js <command> <issue>");
		expect(r.ghCalled).toBe(false);
	});

	it("refuses an unknown flag with the command's usage, exit 2", () => {
		const r = cli("tick", "920", "--match", "x", "--bogus");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown flag: --bogus");
		expect(r.stderr).toContain("usage: issue-body.js tick");
		expect(r.ghCalled).toBe(false);
	});
});

describe("the CLI", () => {
	const run = (...args: string[]) => {
		const r = runInProcess(path.join(__dirname, "issue-body.js"), args, {
			env: process.env,
		});
		if (r.status !== 0)
			throw Object.assign(
				new Error(`issue-body.js exited ${r.status}\n${r.stderr}`),
				r,
			);
		return r.stdout;
	};

	it("appends into a named section", () => {
		fs.writeFileSync(store, "## Decisions so far\n\n- #128 — one helper\n");
		run(
			"append-section",
			"96",
			"--heading",
			"Decisions so far",
			"--text",
			"- #131 — safe path",
		);
		expect(readBody()).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — safe path\n",
		);
	});

	it("appends a multi-line --file under the heading in one write", () => {
		fs.writeFileSync(store, "## Decisions so far\n\n- #128 — one helper\n");
		const file = path.join(dir, "lines.md");
		fs.writeFileSync(file, "- #131 — a\n- #132 — b\n- #133 — c\n");
		run(
			"append-section",
			"96",
			"--heading",
			"Decisions so far",
			"--file",
			file,
		);
		expect(readBody()).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — a\n- #132 — b\n- #133 — c\n",
		);
		expect(readEdits()).toBe(1);
	});

	// lucmoseley/mantahostels#133
	it("replace refuses on divergence instead of retrying, leaving the parallel edit in place", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "all");
		vi.stubEnv("STUB_CLOBBER_BODY", "## Log\n\nv0\n\nENTRY-B\n");
		const next = path.join(dir, "next.md");
		fs.writeFileSync(next, "wholly new body\n");

		let status = 0;
		try {
			run("replace", "96", "--file", next);
		} catch (e) {
			status = (e as { status: number }).status;
		}
		expect(status).toBe(1);
		expect(readEdits()).toBe(1);
		expect(readBody()).toContain("ENTRY-B");
	});

	it("replace writes a valid non-blank --file", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const next = path.join(dir, "next.md");
		fs.writeFileSync(next, "wholly new body\n");
		run("replace", "96", "--file", next);
		expect(readEdits()).toBe(1);
		expect(readBody()).toBe("wholly new body\n");
	});

	// lucmoseley/mantahostels#1579
	it.each(["", "   \n\t \n"])(
		"replace refuses a --file whose contents are %j, naming the file and editing nothing",
		(contents) => {
			fs.writeFileSync(store, "## Log\n\nv0\n");
			const next = path.join(dir, "empty.md");
			fs.writeFileSync(next, contents);

			let status = 0;
			let stderr = "";
			try {
				run("replace", "96", "--file", next);
			} catch (e) {
				status = (e as { status: number }).status;
				stderr = (e as { stderr: string }).stderr;
			}
			expect(status).toBe(2);
			expect(stderr).toContain("empty or whitespace-only");
			expect(stderr).toContain(next);
			expect(readEdits()).toBe(0);
			expect(readBody()).toBe("## Log\n\nv0\n");
		},
	);

	const refusal = (...args: string[]) => {
		try {
			run(...args);
		} catch (e) {
			return e as { status: number; stderr: string };
		}
		throw new Error("expected a refusal");
	};

	it("refuses an edit that adds a gate line or a prose wait with no basis, and edits nothing (#672)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const next = path.join(dir, "next.md");
		fs.writeFileSync(next, "**Gated until:** 2026-10-05 — a week\n");
		for (const r of [
			refusal("replace", "96", "--file", next),
			refusal("append", "96", "--text", "run it two weeks after the fix"),
		]) {
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("no `**Gate basis:**` line");
		}
		expect(readEdits()).toBe(0);
	});

	it("refuses an edit that adds a gate whose check prints nothing, and edits nothing (#3487)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = refusal(
			"append",
			"96",
			"--text",
			"**Gated on:** it lands — check: `true` — abandon if: it is dropped\n**Gate basis:** the landing sets it",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("Nothing written: the `check:` `true`");
		expect(r.stderr).toContain('|| echo "unmet: not on main"');
		expect(readEdits()).toBe(0);
	});

	it("tests a check written after the abort clause before it writes the gate (#8586)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		for (const [tail, says] of [
			["— abandon if: it is dropped — check: `true`", "reads as NO-OUTPUT"],
			[
				"— check: `true` — abandon if: a — check: `true`",
				"more than one `— check:`",
			],
		] as const) {
			const r = refusal(
				"append",
				"96",
				"--text",
				`**Gated on:** it lands ${tail}\n**Gate basis:** the landing sets it`,
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
		}
		expect(readEdits()).toBe(0);
	});

	it("judges a --repo edit's check against that repo's checkout, and refuses where there is none (#3487)", () => {
		const home = path.join(dir, "home");
		const root = path.join(home, "theirs");
		fs.mkdirSync(path.join(root, ".git"), { recursive: true });
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "owner/theirs" }),
		);
		fs.writeFileSync(
			path.join(root, "their-file.txt"),
			"unmet: their reading\n",
		);
		vi.stubEnv("HOME", home);
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const line =
			"**Gated on:** it lands — check: `cat their-file.txt` — abandon if: it is dropped\n**Gate basis:** the landing sets it";

		const none = refusal(
			"append",
			"96",
			"--repo",
			"owner/nobody",
			"--text",
			line,
		);
		expect(none.status).toBe(2);
		expect(none.stderr).toContain(`no checkout under ${home} tracks`);
		expect(none.stderr).toContain("write the line from its checkout");
		expect(readEdits()).toBe(0);

		run("append", "96", "--repo", "owner/theirs", "--text", line);
		expect(fs.readFileSync(store, "utf8")).toContain("cat their-file.txt");
	});

	const dryReplace = (contents: string) => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_EDIT_FAILS", "1");
		const next = path.join(dir, "next.md");
		fs.writeFileSync(next, contents);
		return runInProcess(
			path.join(__dirname, "issue-body.js"),
			["replace", "96", "--file", next, "--dry-run"],
			{ env: process.env },
		);
	};

	it("replace --dry-run prints the body it would write and writes nothing (#821)", () => {
		const r = dryReplace("wholly new body\n");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("wholly new body\n");
		expect(readBody()).toBe("## Log\n\nv0\n");
	});

	it("replace --dry-run is refused for a missing basis, as a real replace is", () => {
		const r = dryReplace("**Gated until:** 2026-10-05 — a week\n");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no `**Gate basis:**` line");
	});

	it("hands over rule:roadmap-gating on a write adding a gate line, and only then (#823)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const gated = runInProcess(
			path.join(__dirname, "issue-body.js"),
			[
				"append",
				"96",
				"--text",
				"**Gated until:** 2026-10-09 — x\n**Gate basis:** y",
			],
			{ env: process.env },
		);
		expect(gated.status).toBe(0);
		expect(gated.stderr.match(/rule that governs it/g)).toHaveLength(1);
		const plain = runInProcess(
			path.join(__dirname, "issue-body.js"),
			["append", "96", "--text", "unrelated note"],
			{ env: process.env },
		);
		expect(plain.status).toBe(0);
		expect(plain.stderr).not.toContain("§Gating an issue");
	});

	it("refuses a window the basis does not name, naming it (#823)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = refusal(
			"append",
			"96",
			"--text",
			"**Gated on:** x — abandon if: 7 days pass after creation\n**Gate basis:** 3 days",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain('"7 days", a window the `**Gate basis:**` line');
		expect(r.stderr).toContain(
			"Rule: docs/agents/issue-tracker.md §Gating an issue",
		);
		expect(readEdits()).toBe(0);
	});

	it("leaves a body's existing fault editable, and passes a written basis", () => {
		fs.writeFileSync(store, "run it after a week live\n");
		run("append", "96", "--text", "unrelated note");
		expect(readBody()).toContain("unrelated note");
		run(
			"append",
			"96",
			"--text",
			"no earlier than 2026-09-29\n**Gate basis:** counters live 24 hours (#616)",
		);
		expect(readBody()).toContain("Gate basis");
	});

	it("refuses a basis citing only its own issue, printing the template (#4946)", () => {
		fs.writeFileSync(store, "run it after a week live\n");
		const r = refusal(
			"append",
			"96",
			"--text",
			"**Gate basis:** #96 asks for a week",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			'this edit adds the basis "#96 asks for a week", which carries no warrant, as the wording patterns read it. Every gate line',
		);
		expect(r.stderr).toContain(readRuleText("gate-basis-line"));
		expect(readEdits()).toBe(0);
		run("append", "96", "--text", "**Gate basis:** #97 ruled a week");
		expect(readBody()).toContain("#97 ruled a week");
	});
});

describe("the gate act (#3301)", () => {
	const Me = "issue-body-gate-session";
	// #3577
	const sb = freshSandbox(() => {
		vi.stubEnv("WFC_GH", gh);
	});
	const Gate = "**Gated until:** 2026-10-09 — x\n**Gate basis:** y";
	const acts = () => arbiter.readActsBy(Me, [sb.repo]).acts;
	const run = (...args: string[]) =>
		runInProcess(SCRIPT, args, {
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: Me },
		});
	const replaceWith = (body: string, ...flags: string[]) => {
		const next = path.join(dir, "next.md");
		fs.writeFileSync(next, body);
		return run("replace", "96", "--file", next, ...flags);
	};

	it("records one gate act where a write gives the issue its first gate line", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		expect(run("append", "96", "--text", Gate).status).toBe(0);
		expect(acts()).toEqual(["gate acme/widgets#96"]);
	});

	it("still writes, recording nothing, where the repo will not resolve", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_REPO_FAILS", "1");
		const r = run("append", "96", "--text", Gate);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("gated, but no gate act was recorded");
		expect(readBody()).toContain("Gated until");
		expect(acts()).toEqual([]);
	});

	it("records a Gated on line as it does a Gated until one", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const on =
			"**Gated on:** x — check: echo unmet — abandon if: never\n**Gate basis:** y";
		expect(run("append", "96", "--text", on).status).toBe(0);
		expect(acts()).toEqual(["gate acme/widgets#96"]);
	});

	it("records nothing where a rival's write, not this one, added the gate", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "1");
		vi.stubEnv("STUB_CLOBBER_BODY", `## Log\n\nv0\n\n${Gate}\n`);
		expect(run("append", "96", "--text", "ENTRY-A").status).toBe(0);
		expect(readBody()).toContain("ENTRY-A");
		expect(acts()).toEqual([]);
	});

	it("names the --repo it wrote to, and records a whole-body replace too", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		expect(replaceWith(`${Gate}\n`, "--repo", "o/r").status).toBe(0);
		expect(acts()).toEqual(["gate o/r#96"]);
	});

	it("records nothing for a reworded or removed gate line, or a dry run", () => {
		fs.writeFileSync(store, `${Gate}\n`);
		expect(replaceWith(`${Gate.replace("10-09", "10-11")}\n`).status).toBe(0);
		expect(run("delete-lines", "96", "--match", "Gated until").status).toBe(0);
		fs.writeFileSync(store, "## Log\n\nv0\n");
		expect(run("append", "96", "--text", Gate, "--dry-run").status).toBe(0);
		expect(replaceWith(`${Gate}\n`, "--dry-run").status).toBe(0);
		expect(readEdits()).toBe(2);
		expect(acts()).toEqual([]);
	});
});

describe("a Reached by line written after filing (#7262)", () => {
	const session = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
	const reached = (command: string) =>
		`**Reached by:** \`${command}\` in session ${session}`;
	const typed = (command: string) => {
		const project = projectDirs()[0] ?? "";
		fs.mkdirSync(project, { recursive: true });
		fs.writeFileSync(
			path.join(project, `${session}.jsonl`),
			buildCall("Bash", { command }),
		);
	};

	it("refuses an append whose session's transcript does not hold the command", () => {
		fs.writeFileSync(store, "Repro.\n");
		typed("git status");
		const r = ib("append", "96", "--text", reached("git -C ../x status"));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`session ${session} typed no Bash command holding \`git -C ../x status\``,
		);
		expect(r.stderr).toContain("or drop the line");
		expect(readEdits()).toBe(0);
	});

	it("refuses a replace naming a session with no transcript here", () => {
		fs.writeFileSync(store, "Repro.\n");
		const file = path.join(dir, "next.md");
		fs.writeFileSync(file, `Repro.\n\n${reached("git -C ../y status")}\n`);
		const r = ib("replace", "96", "--file", file);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`names session ${session}, and no transcript of it is on this machine`,
		);
		expect(r.stderr).toContain("or drop the line");
		expect(readEdits()).toBe(0);
	});

	it("writes a line the transcript bears out, and leaves a line already there unchecked", () => {
		fs.writeFileSync(store, "Repro.\n");
		typed("cd y && git -C ../z status");
		expect(
			ib("append", "96", "--text", reached("git -C ../z status")).status,
		).toBe(0);
		expect(readBody()).toContain(reached("git -C ../z status"));
		fs.rmSync(projectDirs()[0] ?? "", { recursive: true, force: true });
		expect(ib("append", "96", "--text", "More.").status).toBe(0);
		expect(readEdits()).toBe(2);
	});
});
