// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { store as arbiter, freshSandbox } from "./lib/arbiter-testkit.ts";
import {
	callLogPath,
	FALLBACK_LEAD,
	installJudgeFake,
	type JudgeFakePlan,
	MODEL_LEAD,
	OVERRIDE_LEAD,
	OVERRIDE_LINE,
	OVERRIDE_REASON,
	REVIEWED_LINE,
	readJudgeCalls,
} from "./lib/gate-judge-fake.ts";
import { asRecorded } from "./lib/gh-fake.ts";
import { installGhStubServer, stubGhScript } from "./lib/gh-stub.ts";
import { readJsonl } from "./lib/jsonl.js";
import { projectDirs } from "./lib/project-dirs.js";
import { readRuleText } from "./lib/rule-text.js";
import { runInProcess } from "./lib/run-in-process.js";
import { buildCall } from "./lib/session-calls-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const judgeFake = installJudgeFake();

let dir: string;
let store: string;
let counter: string;
let gh: string;

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const store = env.STUB_STORE;
const counter = env.STUB_COUNTER;
if (argv[0] === "issue" && argv[1] === "view") {
	out(JSON.stringify({ body: fs.readFileSync(store, "utf8"), title: "shell-parse: a corner" }));
	exit(0);
}
if (argv[0] === "repo" && argv[1] === "view") {
	if (env.STUB_REPO_FAILS) {
		err("gh stub: no default repo\\n");
		exit(1);
	}
	out(${JSON.stringify(asRecorded("repoView", { nameWithOwner: "acme/widgets" }))});
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "edit") {
	if (env.STUB_EDIT_FAILS) {
		err("gh stub: an edit was attempted\\n");
		exit(1);
	}
	if (env.STUB_LOCK_SEEN && fs.existsSync(env.STUB_LOCK))
		fs.copyFileSync(env.STUB_LOCK, env.STUB_LOCK_SEEN);
	const n = Number(fs.readFileSync(counter, "utf8")) + 1;
	fs.writeFileSync(counter, String(n));
	const bodyFile = path.resolve(cwd, argv[argv.indexOf("--body-file") + 1]);
	fs.writeFileSync(store, fs.readFileSync(bodyFile, "utf8"));
	const on = (env.STUB_CLOBBER_ON || "").split(",").filter(Boolean);
	if (on.includes("all") || on.includes(String(n))) {
		fs.writeFileSync(store, env.STUB_CLOBBER_BODY);
	}
	exit(0);
}
err("gh stub: unsupported: " + argv.join(" ") + "\\n");
exit(1);
`;
const stubGh = installGhStubServer(HANDLER);

const readEdits = () => Number(fs.readFileSync(counter, "utf8"));
const readBody = () => fs.readFileSync(store, "utf8");

const SCRIPT = path.join(__dirname, "issue-body.js");
const ib = (...args: string[]) =>
	runInProcess(SCRIPT, args, { env: process.env });

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-body-test-"));
	store = path.join(dir, "body.md");
	counter = path.join(dir, "edits");
	fs.writeFileSync(counter, "0");
	gh = stubGh(dir).gh;
	vi.stubEnv("WFC_GH", gh);
	vi.stubEnv("STUB_STORE", store);
	vi.stubEnv("STUB_COUNTER", counter);
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "config"));
	vi.stubEnv("CLAUDE_JOB_DIR", path.join(dir, "job"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("every command but replace is idempotent", () => {
	const cases: [string, string[], string][] = [
		["append", ["append", "96", "--text", "ENTRY-A"], "## Log\n\nv0\n"],
		[
			"append-section",
			[
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — the safe path",
			],
			"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
		],
		[
			"append-section, several lines",
			[
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"- held\n  - sub\n- new\n- new",
			],
			"## Log\n\n- held\n\n## Other\n\nfog\n",
		],
		[
			"append-decision",
			["append-decision", "96", "--child", "531", "--gist", "keyed append"],
			"## Decisions so far\n\n- #528 — neighbour's line\n",
		],
		[
			"delete-lines",
			["delete-lines", "96", "--match", "drop me"],
			"keep\ndrop me now\nkeep\n",
		],
		[
			"tick",
			["tick", "96", "--match", "criterion one"],
			"- [ ] criterion one\n- [ ] criterion two\n",
		],
		[
			"annotate",
			[
				"annotate",
				"96",
				"--match",
				"criterion two",
				"--text",
				"**waived:** out of scope",
			],
			"- [ ] criterion one\n- [ ] criterion two\n",
		],
	];

	it.each(cases)("%s: running it twice writes once", (_name, args, start) => {
		fs.writeFileSync(store, start);
		expect(ib(...args).status).toBe(0);
		const once = readBody();
		expect(once).not.toBe(start);
		expect(readEdits()).toBe(1);
		expect(ib(...args).status).toBe(0);
		expect(readEdits()).toBe(1);
		expect(readBody()).toBe(once);
	});
});

describe("what each command actually does", () => {
	const leaves = (start: string, ...args: string[]) => {
		fs.writeFileSync(store, start);
		const r = ib(...args);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		return readBody();
	};
	const refusal = (start: string, ...args: string[]) => {
		fs.writeFileSync(store, start);
		const r = ib(...args);
		expect(r.status).toBe(2);
		expect(readEdits()).toBe(0);
		return r.stderr;
	};

	it("append puts the block at the end, once", () => {
		expect(leaves("## Log\n\nv0", "append", "96", "--text", "ENTRY-A")).toBe(
			"## Log\n\nv0\n\nENTRY-A\n",
		);
	});

	it("append-section lands under its own heading, not a later one", () => {
		expect(
			leaves(
				"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — the safe path",
			),
		).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — the safe path\n\n## Not yet specified\n\nfog\n",
		);
	});

	it("append-section appends each line of a multi-line text, in order", () => {
		expect(
			leaves(
				"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — a\n\n- #132 — b\n- #133 — c\n",
			),
		).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — a\n- #132 — b\n- #133 — c\n\n## Not yet specified\n\nfog\n",
		);
	});

	it("append-section skips a line already in the section and lands the rest", () => {
		expect(
			leaves(
				"## Log\n\n- same\n\n## Other\n\n- new\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"- same\n- new",
			),
		).toBe("## Log\n\n- same\n- new\n\n## Other\n\n- new\n");
	});

	it("append-section refuses a text with no non-blank line", () => {
		expect(
			refusal(
				"## Log\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"\n  \n",
			),
		).toContain("nothing to append");
	});

	it("append-section refuses a '## ' line, which would open a section mid-section, offering append --file instead", () => {
		expect(
			refusal(
				"## Log\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"## New\n- a",
			),
		).toContain("for a new '## ' section use append --file");
	});

	it("append-section refuses a heading that is not there, naming the heading", () => {
		expect(
			refusal(
				"## Something else\n\nbody\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- x",
			),
		).toContain("no '## Decisions so far' section");
	});

	it("delete-lines drops every matching line", () => {
		expect(
			leaves(
				"keep\ndrop me now\nkeep\n",
				"delete-lines",
				"96",
				"--match",
				"drop me",
			),
		).toBe("keep\nkeep\n");
	});

	it("tick ticks only the matching box", () => {
		expect(
			leaves(
				"- [ ] criterion one\n- [ ] criterion two\n",
				"tick",
				"96",
				"--match",
				"criterion one",
			),
		).toBe("- [x] criterion one\n- [ ] criterion two\n");
	});

	it("annotate waives a criterion without touching its neighbour", () => {
		expect(
			leaves(
				"- [ ] criterion one\n- [ ] criterion two\n",
				"annotate",
				"96",
				"--match",
				"criterion two",
				"--text",
				"**waived:** out of scope",
			),
		).toBe(
			"- [ ] criterion one\n- [ ] criterion two **waived:** out of scope\n",
		);
	});

	it("tick refuses when nothing matches, quoting the match text — silence would read as success", () => {
		expect(
			refusal(
				"- [ ] criterion one\n",
				"tick",
				"96",
				"--match",
				"criterion nine",
			),
		).toContain("no checkbox line contains: criterion nine");
	});
});

describe("the write loop", () => {
	it("writes nothing at all when the change is already present", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n\nENTRY-A\n");
		expect(ib("append", "96", "--text", "ENTRY-A").status).toBe(0);
		expect(readEdits()).toBe(0);
	});

	it("refuses a nonsense attempt count instead of reporting NaN writes", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = ib("append", "96", "--text", "ENTRY-A", "--attempts", "abc");
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/positive whole number/);
		expect(readEdits()).toBe(0);
	});

	it("dry-run prints the body and writes nothing", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = ib("append", "96", "--text", "ENTRY-A", "--dry-run");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("ENTRY-A");
		expect(readEdits()).toBe(0);
		expect(readBody()).toBe("## Log\n\nv0\n");
	});

	// lucmoseley/mantahostels#128
	it("repairs a clobber by re-applying onto the rival's body, so both survive", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "1");
		vi.stubEnv("STUB_CLOBBER_BODY", "## Log\n\nv0\n\nENTRY-B\n");

		const r = ib("append", "96", "--text", "ENTRY-A");

		expect(readBody()).toContain("ENTRY-A");
		expect(readBody()).toContain("ENTRY-B");
		expect(r.stdout).toContain("written and verified (2 writes)");
	});

	it("gives up loudly and saves the unwritten body when a rival never stops", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "all");
		vi.stubEnv("STUB_CLOBBER_BODY", "## Log\n\nv0\n\nENTRY-B\n");

		const r = ib("append", "96", "--text", "ENTRY-A", "--attempts", "3");
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/gave up after 3 writes/);
		expect(readEdits()).toBe(3);

		const rescue = path.join(
			process.env.CLAUDE_JOB_DIR as string,
			"tmp",
			"issue-96-unwritten.md",
		);
		expect(fs.readFileSync(rescue, "utf8")).toContain("ENTRY-A");
	});
});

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

describe("the model reading of an edit (#4969)", () => {
	const Wait = "Re-measure over seven days of those records.";
	const OldWait = "Re-measure once those records hold 500 ticks.";
	const buildWait = (sentence: string, window: string) => ({
		sentence,
		on: "data",
		window,
		basisNamesWindow: false,
	});
	let log = "";
	const nextBody = (text: string) => {
		const file = path.join(dir, "next.md");
		fs.writeFileSync(file, text);
		return file;
	};
	const edit = (plan: JudgeFakePlan, ...args: string[]) => {
		const judge = judgeFake.env(dir, plan);
		log = judge.log;
		return runInProcess(SCRIPT, args, {
			env: { ...process.env, ...judge.env },
		});
	};

	const found = {
		reading: { waits: [buildWait(Wait, "seven days")], bases: [] },
	};

	it("refuses an edit whose wait only the model reads, printing the template and the override", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(found, "append", "96", "--text", Wait);
		expect(r.status).toBe(2);
		const refusal = r.stderr.slice(r.stderr.indexOf("Nothing written:"));
		expect(refusal).toContain(`Nothing written: this edit adds ${MODEL_LEAD}:`);
		expect(refusal).toContain(`"${Wait}" makes work wait on data accumulating`);
		expect(refusal).toContain("The line's template: `**Gate basis:**");
		expect(refusal).toContain(
			"`**Gate judge override:** <why the reading is wrong>`",
		);
		expect(readEdits()).toBe(0);
	});

	it("writes an edit whose override gives a reason, saying it was honoured", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			found,
			"append",
			"96",
			"--text",
			`${Wait}\n${OVERRIDE_LINE}`,
		);
		expect(r.status).toBe(0);
		expect(readBody()).toContain(Wait);
		expect(r.stderr.split(OVERRIDE_LEAD)).toHaveLength(2);
		expect(readJsonl(callLogPath())?.rows).toContainEqual(
			expect.objectContaining({
				route: "issue-body",
				issue: 96,
				override: OVERRIDE_REASON,
			}),
		);
	});

	it("refuses an edit adding an override with its own reviewed line (#5674)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			found,
			"append",
			"96",
			"--text",
			`${Wait}\n${OVERRIDE_LINE}\n${REVIEWED_LINE}`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"Nothing written: this edit adds a `**Gate judge override reviewed:**` line",
		);
		expect(readEdits()).toBe(0);
	});

	it("refuses an edit adding a founder step that runs a swept scratch file (#8276)", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			found,
			"append",
			"96",
			"--text",
			"Founder step: `! node .claude/tmp/a.js`",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"Nothing written: this edit adds a founder step that needs a file",
		);
		expect(readEdits()).toBe(0);
	});

	it("writes a reviewed line added beneath an override already there (#5674)", () => {
		fs.writeFileSync(store, `## Log\n\n${Wait}\n${OVERRIDE_LINE}\n`);
		const r = edit(found, "append", "96", "--text", REVIEWED_LINE);
		expect(r.status).toBe(0);
		expect(readBody()).toContain(REVIEWED_LINE);
	});

	it("refuses an edit whose override gives no reason", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			found,
			"append",
			"96",
			"--text",
			`${Wait}\n**Gate judge override:**`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("gives no reason, so it clears nothing");
		expect(readEdits()).toBe(0);
	});

	it("refuses an edit the patterns fault, an override line present", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			found,
			"append",
			"96",
			"--text",
			`**Gated until:** 2026-10-05 — a week\n\n${Wait}\n${OVERRIDE_LINE}`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("as the wording patterns read it");
		expect(readEdits()).toBe(0);
	});

	it("prints nothing about an old wait the edit leaves untouched", () => {
		fs.writeFileSync(store, `${OldWait}\n`);
		const r = edit(
			{ reading: { waits: [buildWait(OldWait, "500 ticks")], bases: [] } },
			"append",
			"96",
			"--text",
			"unrelated note",
		);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(MODEL_LEAD);
	});

	it("judges a basis the edit rewrites", () => {
		const basis = "**Gate basis:** 12 ticks an hour (#7), so 90 ticks a shift.";
		fs.writeFileSync(store, `${OldWait}\n\n${basis}\n`);
		const rewritten = "the ticket asks for 500 ticks.";
		const r = edit(
			{
				reading: {
					waits: [
						{ ...buildWait(OldWait, "500 ticks"), basisNamesWindow: true },
					],
					bases: [{ basis: rewritten, class: "restated" }],
				},
			},
			"replace",
			"96",
			"--file",
			nextBody(`${OldWait}\n\n**Gate basis:** ${rewritten}\n`),
		);
		expect(r.stderr).toContain(
			`the basis "${rewritten}" reads as restated, repeating the window or its own ticket's ask`,
		);
		expect(r.stderr).toContain("question 2:");
	});

	it("refuses what the patterns fault, the model's finding in the same message", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit(
			{ reading: { waits: [buildWait(Wait, "seven days")], bases: [] } },
			"append",
			"96",
			"--text",
			`**Gated until:** 2026-10-05 — a week\n\n${Wait}`,
		);
		expect(r.status).toBe(2);
		const refusal = r.stderr.slice(r.stderr.indexOf("Nothing written:"));
		expect(refusal).toContain("no `**Gate basis:**` line");
		expect(refusal).toContain(`It also carries ${MODEL_LEAD}:`);
		expect(readEdits()).toBe(0);
	});

	it("writes on the patterns alone where the reply fails, saying so once", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = edit({ stdout: "not json" }, "append", "96", "--text", Wait);
		expect(r.status).toBe(0);
		expect(readBody()).toContain(Wait);
		expect(r.stderr.split(FALLBACK_LEAD)).toHaveLength(2);
		expect(r.stderr).toContain(
			`${FALLBACK_LEAD} (the judge's reply was not JSON)`,
		);
	});

	it("reads each body once a run, and logs the call with the issue's number", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		fs.rmSync(callLogPath(), { force: true });
		edit(
			{ reading: { waits: [], bases: [] } },
			"append",
			"96",
			"--text",
			"a note",
		);
		expect(readJudgeCalls(log)).toHaveLength(1);
		expect(readJsonl(callLogPath())?.rows).toEqual([
			expect.objectContaining({
				route: "issue-body",
				issue: 96,
				patterns: [],
				model: [],
				fallback: null,
			}),
		]);
	});
});

// #531
describe("append-decision", () => {
	const mapBody =
		"## Decisions so far\n\n- #528 — neighbour's line\n\n## Not yet specified\n\nfog\n";
	const decide = (child: string, gist: string) =>
		runInProcess(
			path.join(__dirname, "issue-body.js"),
			["append-decision", "96", "--child", child, "--gist", gist],
			{ env: process.env },
		);

	it("adds exactly one line to the section, under the ones already there", () => {
		fs.writeFileSync(store, mapBody);
		const r = decide("531", "keyed append");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("issue 96: written and verified");
		expect(readBody()).toBe(
			"## Decisions so far\n\n- #528 — neighbour's line\n- #531 — keyed append\n\n## Not yet specified\n\nfog\n",
		);
	});

	it.each([
		["ending in one newline", "\n"],
		["with no trailing newline", ""],
		["with trailing blank lines", "\n\n\n"],
	])(
		"skips and reports a line already there for this child, whatever its gist, on a body %s",
		(_, tail) => {
			const start = `## Decisions so far\n\n- #528 — neighbour's line\n- #531 — first gist${tail}`;
			fs.writeFileSync(store, start);
			const r = decide("531", "a different gist");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"issue 96: #531 already has a line in Decisions so far, nothing written: - #531 — first gist",
			);
			expect(readEdits()).toBe(0);
			expect(readBody()).toBe(start);
		},
	);

	it.each([
		["an em dash", "#531 — keyed append"],
		["a hyphen", "#531 - keyed append"],
		["an en dash and no spaces", "#531–keyed append"],
		["the prefix written twice", "#531 — #531 — keyed append"],
	])(
		"drops a leading #<child> prefix written with %s, so the line is not doubled (#7471)",
		(_, gist) => {
			fs.writeFileSync(store, mapBody);
			expect(decide("531", gist).status).toBe(0);
			expect(readBody()).toContain("\n- #531 — keyed append\n");
		},
	);

	it("keeps a leading reference to another issue (#7471)", () => {
		fs.writeFileSync(store, mapBody);
		expect(decide("531", "#528 — superseded").status).toBe(0);
		expect(readBody()).toContain("\n- #531 — #528 — superseded\n");
	});

	it("refuses a gist that is only the prefix, writing nothing (#7471)", () => {
		fs.writeFileSync(store, mapBody);
		const r = decide("531", "#531 —");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("append-decision needs a --gist");
		expect(readBody()).toBe(mapBody);
	});

	it("keys on the whole number, so #53 is not mistaken for #531", () => {
		fs.writeFileSync(store, "## Decisions so far\n\n- #53 — shorter\n");
		expect(decide("531", "keyed append").status).toBe(0);
		expect(readBody()).toContain("- #531 — keyed append");
	});

	it("reports a neighbour's line lost in the write as not landed", () => {
		fs.writeFileSync(store, mapBody);
		vi.stubEnv("STUB_CLOBBER_ON", "1");
		vi.stubEnv(
			"STUB_CLOBBER_BODY",
			"## Decisions so far\n\n## Not yet specified\n\nfog\n",
		);
		const r = decide("531", "keyed append");
		expect(r.status).toBe(1);
		expect(r.stdout).not.toContain("written and verified");
		expect(r.stderr).toContain("- #528 — neighbour's line");
		expect(r.stderr).toContain("Restore each with append-section");
		expect(readBody()).toContain("- #531 — keyed append");
		const rescue = path.join(
			process.env.CLAUDE_JOB_DIR as string,
			"tmp",
			"issue-96-before-append.md",
		);
		expect(fs.readFileSync(rescue, "utf8")).toBe(mapBody);
	});

	it("exits 1 naming the map when it has no Decisions so far section, writing nothing", () => {
		fs.writeFileSync(store, "## Something else\n\nbody\n");
		const r = decide("531", "keyed append");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"issue 96: no '## Decisions so far' section — add the section to the map by hand",
		);
		expect(readEdits()).toBe(0);
		expect(readBody()).toBe("## Something else\n\nbody\n");
	});

	it.each([
		["a multi-line gist", "531", "one\ntwo", "single-line --gist"],
		["an empty gist", "531", "  ", "needs a --gist"],
		[
			"a child that is not a number",
			"#531",
			"gist",
			"--child must be an issue number: #531",
		],
	])(
		"refuses %s before reading the map, saying why and editing nothing",
		(_, child, gist, message) => {
			fs.writeFileSync(store, mapBody);
			const r = decide(child, gist);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(message);
			expect(readEdits()).toBe(0);
		},
	);
});

describe("the lock is never observable without its holder (mantahostels#139)", () => {
	const lockDir = () =>
		path.join(process.env.CLAUDE_CONFIG_DIR as string, "issue-locks");
	const lockFile = () => path.join(lockDir(), "owner-repo-96.lock");

	const age = (file: string) => {
		const when = new Date(Date.now() - 61_000);
		fs.utimesSync(file, when, when);
	};

	const appendUnder = (waitMs: number) => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("WFC_ISSUE_LOCK_WAIT_MS", String(waitMs));
		return ib("append", "96", "--repo", "owner/repo", "--text", "ENTRY-A");
	};

	const readSeenMidWrite = () => {
		const seen = path.join(dir, "lock-seen");
		return fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : null;
	};

	beforeEach(() => {
		fs.mkdirSync(lockDir(), { recursive: true });
		vi.stubEnv("STUB_LOCK", lockFile());
		vi.stubEnv("STUB_LOCK_SEEN", path.join(dir, "lock-seen"));
	});

	it("names its holder the instant the lock file exists", () => {
		const r = appendUnder(0);
		expect(r.status).toBe(0);
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
		expect(fs.existsSync(lockFile())).toBe(false);
	});

	it("refuses to steal a fresh lock it cannot parse, leaving it in place and writing without it, saying so", () => {
		fs.writeFileSync(lockFile(), "");
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by an unnamed holder after 0ms; writing without it\n`,
		);
		expect(fs.readFileSync(lockFile(), "utf8")).toBe("");
		expect(readBody()).toContain("ENTRY-A");
	});

	it("prints that it writes without the lock when the lock cannot be created (#595)", () => {
		fs.chmodSync(lockDir(), 0o500);
		try {
			const r = appendUnder(0);
			expect(r.stderr).toBe(
				`issue-body: lock ${lockFile()} cannot be created (EACCES); writing without it\n`,
			);
			expect(readBody()).toContain("ENTRY-A");
		} finally {
			fs.chmodSync(lockDir(), 0o700);
		}
	});

	it("steals an unparseable lock once it has aged out", () => {
		fs.writeFileSync(lockFile(), "");
		age(lockFile());

		const r = appendUnder(0);
		expect(r.stderr).toBe("");
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
	});

	it("judges a lock naming no time of taking as an unnamed holder's", () => {
		fs.writeFileSync(lockFile(), JSON.stringify({ pid: process.pid }));
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by an unnamed holder after 0ms; writing without it\n`,
		);
	});

	it("refuses a lock held by a live process, printing that it writes without it (#595)", () => {
		const held = JSON.stringify({ pid: process.pid, at: Date.now() });
		fs.writeFileSync(lockFile(), held);
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by pid ${process.pid} after 0ms; writing without it\n`,
		);
		expect(fs.readFileSync(lockFile(), "utf8")).toBe(held);
	});

	it("refuses a fresh lock whose holder it may not signal (EPERM) (#4020)", () => {
		const foreign = 4_194_303;
		const realKill = process.kill;
		const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
			if (pid === foreign && signal === 0) {
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			}
			return realKill(pid, signal);
		});
		const held = JSON.stringify({ pid: foreign, at: Date.now() });
		fs.writeFileSync(lockFile(), held);
		try {
			const r = appendUnder(0);
			expect(r.stderr).toBe(
				`issue-body: lock ${lockFile()} is still held by pid ${foreign} after 0ms; writing without it\n`,
			);
			expect(fs.readFileSync(lockFile(), "utf8")).toBe(held);
		} finally {
			kill.mockRestore();
		}
	});

	it("takes a lock whose holder is gone", () => {
		const dead = execFileSync("bash", ["-c", 'echo -n "$$"'], {
			encoding: "utf8",
		});
		fs.writeFileSync(
			lockFile(),
			JSON.stringify({ pid: Number(dead), at: Date.now() }),
		);

		const r = appendUnder(0);
		expect(r.stderr).toBe("");
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
	});

	it("gives up by the deadline on a stale lock it cannot delete (#586)", () => {
		fs.writeFileSync(lockFile(), "");
		age(lockFile());
		const realRm = fs.rmSync;
		let refusals = 0;
		const rm = vi.spyOn(fs, "rmSync").mockImplementation((p, opts) => {
			if (p === lockFile() && refusals++ < 2000) {
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			}
			return realRm(p, opts);
		});
		try {
			const r = appendUnder(100);
			expect(refusals).toBeGreaterThan(0);
			expect(refusals).toBeLessThan(50);
			expect(r.stderr).toMatch(
				/is stale and cannot be removed \(EPERM\); writing without it/,
			);
		} finally {
			rm.mockRestore();
		}
	});

	it("leaves no temp files beside the lock", () => {
		appendUnder(0);
		expect(fs.readdirSync(lockDir())).toEqual([]);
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
