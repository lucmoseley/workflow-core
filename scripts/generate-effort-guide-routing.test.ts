// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileIssueKit, TRACKER } from "./lib/file-issue-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "generate-effort-guide-routing.js");
const FIXTURE = path.join(__dirname, "fixtures/model-routing/fixture.json");
const GUIDE = path.join(__dirname, "../docs/effort-guide.md");
const REAL = path.join(__dirname, "lib/model-routing.json");
const PROSE = "# Guide\n\nBefore.\n\n";
const AFTER = "\n\nAfter.\n";

let dir: string;
let guide: string;
let config: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "effort-routing-"));
	guide = path.join(dir, "guide.md");
	config = path.join(dir, "config");
	fs.mkdirSync(config);
	fs.writeFileSync(
		guide,
		`${PROSE}<!-- routing:begin -->\nstale\n<!-- routing:end -->${AFTER}`,
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (args: string[], routing = FIXTURE) =>
	runInProcess(SCRIPT, [...args, "--guide", guide, "--no-claim"], {
		env: {
			...process.env,
			WFC_MODEL_ROUTING: routing,
			CLAUDE_CONFIG_DIR: config,
		},
	});

interface Editable {
	models: Record<string, { id: string; also: string[] }>;
	session: string;
	harnessAudit: unknown;
	modes: Record<
		"standard" | "burn",
		{
			classes: Record<string, { to: string; effort: string }>;
			route: Record<string, { to: string; effort: string | null }>;
		}
	>;
}

const writeRouting = (edit: (f: Editable) => void) => {
	const f: Editable = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
	edit(f);
	const routing = path.join(dir, "routing.json");
	fs.writeFileSync(routing, JSON.stringify(f));
	return routing;
};

const renderAndCheck = (edit: (f: Editable) => void) => {
	const routing = writeRouting(edit);
	expect(run([], routing).status).toBe(0);
	return run(["--check"], routing);
};

const moveOpus = (f: Editable) => {
	f.models.opus = { id: "test-opus-3", also: ["test-opus-2"] };
};

const MOVED = ["test-fable-1", "test-haiku-1", "test-opus-3", "test-sonnet-1"];

const listExtra = (f: Editable) => {
	f.models.extra = { id: "test-extra-1", also: [] };
	for (const { route } of Object.values(f.modes))
		route.extra = { to: "opus", effort: "low" };
};

const readFiling = (stderr: string) => {
	const command = /^cat <<'BODY'[\s\S]*?^BODY$/m.exec(stderr)?.[0] ?? "";
	const script = `node() { printf '%s\\0' "$@"; cat; }\n${command}\n`;
	const { stdout } = spawnSync("bash", ["-c", script], { encoding: "utf8" });
	const [file = "", ...rest] = stdout.split("\0");
	return { file, args: rest.slice(0, -1), body: rest.at(-1) ?? "" };
};

describe("generate-effort-guide-routing", () => {
	it("fails --check on a stale block, and a write renders the fixture's rows between the markers alone", () => {
		expect(run(["--check"]).status).toBe(1);
		expect(fs.readFileSync(guide, "utf8")).toContain("stale");
		expect(run([]).status).toBe(0);
		const text = fs.readFileSync(guide, "utf8");
		expect(text.startsWith(PROSE)).toBe(true);
		expect(text.endsWith(`<!-- routing:end -->${AFTER}`)).toBe(true);
		expect(text.split("\n").filter((l) => l.startsWith("|"))).toEqual([
			"| Job | Burn off | Burn on |",
			"|---|---|---|",
			"| A launched `/implement` session, a `copy-draft` ticket's excepted | `test-fable-1`, `low` | `test-haiku-1`, `low` |",
			"| Every other session | `test-haiku-1`, `low` | `test-haiku-1`, `low` |",
			"| Code review | `test-opus-2`, `high` | `test-sonnet-1`, `high` |",
			"| A subagent naming no model | its parent's | `test-fable-1`, `high` |",
			"| The `concision-reader` agent type | `test-haiku-1`, `high` | `test-sonnet-1`, `low` |",
			"| Every `haiku` dispatch | `test-haiku-1`, `low` | `test-fable-1`, `high` |",
			"| The hook gate judge and every other direct call, every `sonnet` dispatch | `test-opus-2`, as asked, else `high` | `test-sonnet-1`, `max` |",
			"| Legal and regulatory research, every `opus` dispatch | `test-opus-2`, `high` | `test-sonnet-1`, as asked |",
			"| Every `fable` dispatch | `test-fable-1`, `max` | `test-haiku-1`, as asked, else `low` |",
		]);
	});

	it("renders the shipped routing as one row a job, jobs that run alike sharing it (#8430)", () => {
		run([], REAL);
		const rows = fs
			.readFileSync(guide, "utf8")
			.split("\n")
			.filter((l) => l.startsWith("| ") && !l.startsWith("| Job"));
		expect(rows).toHaveLength(6);
		expect(rows[4]).toMatch(
			/concision-reader.*every `haiku` dispatch.*every `sonnet` dispatch/,
		);
	});

	it("passes --check on a fresh render, and fails it once the block is edited", () => {
		run([]);
		expect(run(["--check"]).status).toBe(0);
		const text = fs.readFileSync(guide, "utf8");
		fs.writeFileSync(guide, text.replace("`high` |", "`max` |"));
		const r = run(["--check"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("does not match");
		expect(r.stderr).toContain(guide);
		expect(r.stderr).toContain("Regenerate it");
	});

	it("exits 2 on a guide with no marker pair, writing nothing", () => {
		fs.writeFileSync(guide, PROSE);
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no routing:begin / routing:end marker pair");
		expect(fs.readFileSync(guide, "utf8")).toBe(PROSE);
	});

	it("exits 2 where the routing file will not load", () => {
		const broken = path.join(dir, "routing.json");
		fs.writeFileSync(broken, "{");
		const r = run(["--check"], broken);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(broken);
	});

	it("finds the real guide's block matching the real routing file", () => {
		const r = runInProcess(SCRIPT, ["--check", "--guide", GUIDE], {
			env: {
				...process.env,
				WFC_MODEL_ROUTING: REAL,
				CLAUDE_CONFIG_DIR: config,
			},
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});
});

describe("the harness audit owed on a change of routed models (#8460)", () => {
	const filing = fileIssueKit();

	it("refuses a routed model's new id, naming the last audit and the field to update", () => {
		const r = renderAndCheck(moveOpus);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("the last harness audit, #11, covered");
		expect(r.stderr).toContain(
			`"harnessAudit": { "models": ${JSON.stringify(MOVED)}, "issue": <number> }`,
		);
		expect(r.stderr).not.toContain("does not match");
	});

	it("prints a command that file-issue.js files as it stands", () => {
		const { file, args, body } = readFiling(renderAndCheck(moveOpus).stderr);
		expect(file).toMatch(/scripts\/file-issue\.js$/);
		expect(body).toContain("test-opus-3");
		expect(body).toContain("#11");
		filing.setUp();
		const filed = filing.core(args, { stdin: body, bare: true });
		expect(filed.stderr).toBe("");
		expect(filed.status).toBe(0);
		expect(filing.readCreates()).toHaveLength(1);
	});

	it("asks which adopting repos need an audit of their own, each filed in that repo's tracker (#8514)", () => {
		const { body } = readFiling(renderAndCheck(moveOpus).stderr);
		const adopters = body.split("## Adopting repos")[1] ?? "";
		expect(adopters).toMatch(/for each adopting repo.*test-opus-3.*\?/i);
		expect(body).toMatch(/^Keys: .*\badopters\b/);
		expect(adopters).toMatch(/node \S*scripts\/check-release-lag\.js/);
		expect(adopters).toContain("file one in that repo's own tracker");
		expect(adopters).toMatch(/#8509.*plain agents/);
	});

	it("says what to do where the filer lists a similar open issue, and the flag it names files the audit", () => {
		const { stderr } = renderAndCheck(moveOpus);
		expect(stderr).toContain("otherwise add the `--distinct-from` it prints");
		const { args, body } = readFiling(stderr);
		filing.setUp();
		filing.serveIssues([
			...TRACKER,
			{
				number: 900,
				state: "OPEN",
				title: "Audit the harness for code written for older models",
			},
		]);
		const file = (extra: string[]) =>
			filing.core([...args, ...extra], { stdin: body, bare: true });
		const listed = file([]);
		expect(listed.status).toBe(2);
		expect(listed.stderr).toContain("--distinct-from 900.");
		expect(file(["--distinct-from", "900"]).status).toBe(0);
		expect(filing.readCreates()).toHaveLength(1);
	});

	it("passes once the file names a new audit issue with the routed models, in any order", () => {
		const r = renderAndCheck((f) => {
			moveOpus(f);
			f.harnessAudit = { models: MOVED.toReversed(), issue: 12 };
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it.each<[string, (f: Editable) => void]>([
		[
			"an effort",
			(f) => {
				f.modes.standard.route.haiku = { to: "haiku", effort: "max" };
			},
		],
		["a listed model that no row routes to", listExtra],
	])("passes a change to %s alone", (_, edit) => {
		const r = renderAndCheck(edit);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it.each<[string, (f: Editable) => void]>([
		[
			"a dispatch row",
			(f) => {
				f.modes.burn.route.fable = { to: "extra", effort: "low" };
			},
		],
		[
			"an agent-type row",
			(f) => {
				f.modes.burn.classes["concision-reader"] = {
					to: "extra",
					effort: "low",
				};
			},
		],
	])("counts a model that only %s of burn mode names", (_, edit) => {
		const r = renderAndCheck((f) => {
			listExtra(f);
			edit(f);
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/routes work to [^,]*`test-extra-1`/);
	});

	it("counts the session model", () => {
		const r = renderAndCheck((f) => {
			listExtra(f);
			f.session = "extra";
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/routes work to [^,]*`test-extra-1`/);
	});

	it.each([
		["missing", undefined],
		["without its issue", { models: MOVED }],
		["without its models", { issue: 12 }],
	])("refuses a record that is %s", (_, record) => {
		const r = renderAndCheck((f) => {
			f.harnessAudit = record;
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("records no harness audit");
		expect(r.stderr).toContain(
			'must be {"models": [<full model ids>], "issue": <number>}. Restore it from git.',
		);
	});
});
