// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	fragment,
	group,
	guard,
	OVER_EACH,
	OVER_N,
	OVER_TOTAL,
	RULE_CAP,
	readFindings,
	readSessionFindings,
	ruleCap,
	run,
	SCRIPT,
	SESSION_CAP,
	selfPlugin,
	settings,
	write,
} from "./lib/context-budget-session-cap-testkit.ts";
import { PROFILES } from "./lib/fault-profiles.js";
import { runInProcess } from "./lib/run-in-process.js";

const NEW_FAULTS = path.resolve(__dirname, "checker-new-faults.js");
const ROOT = path.resolve(__dirname, "..");

const RATCHET_CAP = 57_000;

const readTools = () => run("--json").json().session.tools;
const readRatchetFindings = () => readFindings("OVER-RATCHET");

const RATCHET_TOOLS = ["Bash", "Write", "Edit", "NotebookEdit", "Read"];

function ratchetTotal(total: number) {
	const perTool = Math.ceil(total / RATCHET_TOOLS.length);
	if (perTool >= SESSION_CAP)
		throw new Error(
			`ratchetTotal(${total}) puts ${perTool} B on one tool, at or over SESSION_CAP (${SESSION_CAP}) — widen RATCHET_TOOLS`,
		);
	const chunk = Math.floor(RULE_CAP / 2);
	const wire = (matcher: string, bytes: number) => {
		const names: string[] = [];
		for (let i = 0, left = bytes; left > 0; i++) {
			const size = Math.min(chunk, left);
			const id = `rule-${matcher.toLowerCase()}-${i}`;
			fragment(id, size);
			const name = `guard-${matcher.toLowerCase()}-${i}.js`;
			guard(name, [id]);
			names.push(name);
			left -= size;
		}
		return names;
	};
	const wiring: Record<string, string[]> = {};
	let left = total;
	for (const matcher of RATCHET_TOOLS) {
		const share = Math.min(perTool, left);
		wiring[matcher] = wire(matcher, share);
		left -= share;
	}
	settings(wiring);
	return total;
}

function readDirection(staged: unknown, baseline: unknown) {
	const at = fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-direction-"));
	const file = (name: string, body: unknown) => {
		const abs = path.join(at, name);
		fs.writeFileSync(abs, JSON.stringify(body));
		return abs;
	};
	const r = runInProcess(
		NEW_FAULTS,
		[
			"context-budget",
			file("staged.json", staged),
			file("baseline.json", baseline),
		],
		{ cwd: ROOT },
	);
	fs.rmSync(at, { recursive: true, force: true });
	return { code: r.status, out: r.stdout };
}

describe("the per-session rule-emission cap", () => {
	it("prints the figure and passes while every group is under cap", () => {
		settings({ Bash: group("Bash", 2, 1000) });
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"REACHABLE RULE TEXT PER SESSION, PER PreToolUse TOOL",
		);
		expect(r.stderr).toContain("2000 B  Bash");
		expect(r.stderr).toContain(
			"scripts/guard-bash-0.js (1 id over 1 injection)",
		);
	});

	it("carries the per-tool figures in --json", () => {
		settings({ Bash: group("Bash", 2, 1000) });
		const t = readTools();
		expect(t.Bash.bytes).toBe(2000);
		expect(t.Bash.guards.map((g: { file: string }) => g.file)).toEqual([
			"scripts/guard-bash-0.js",
			"scripts/guard-bash-1.js",
		]);
		expect(run("--json").json().session.cap).toBe(SESSION_CAP);
	});

	it("warns, and only warns, on a group at or over the cap, recording the surface, its total and the cap", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		const [finding] = readSessionFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("session:Bash");
		expect(finding.total).toBe(OVER_TOTAL);
		expect(finding.cap).toBe(SESSION_CAP);
		expect(finding.message).toContain(`${OVER_TOTAL} B`);
	});

	it("headlines a group exactly on the cap as AT CAP, not OVER CAP", () => {
		ruleCap(SESSION_CAP + 1);
		fragment("rule-exact", SESSION_CAP);
		guard("guard-exact.js", ["rule-exact"]);
		settings({ Bash: ["guard-exact.js"] });
		const r = run("--notify");
		expect(r.stdout).toContain("PreToolUse BASH AT CAP");
		expect(r.stdout).toContain("landing exactly on it");
		expect(r.stdout).not.toContain("PreToolUse BASH OVER CAP");
		expect(readSessionFindings()[0].over).toBe(0);
	});

	it("raises one finding per over-cap tool, not one for the worst", () => {
		settings({
			Bash: group("Bash", OVER_N, OVER_EACH),
			Write: group("Write", OVER_N, OVER_EACH),
		});
		expect(
			readSessionFindings()
				.map((f: { surface: string }) => f.surface)
				.sort(),
		).toEqual(["session:Bash", "session:Write"]);
	});

	it("reports a matcher group with no emitters as zero, not as absent", () => {
		write("scripts/guard-silent.js", "module.exports = () => ({});\n");
		settings({ Bash: group("Bash", 1, 1000), Read: ["guard-silent.js"] });
		const t = readTools();
		expect(Object.keys(t).sort()).toEqual(["Bash", "Read"]);
		expect(t.Read).toEqual({ bytes: 0, ids: [], guards: [] });
	});

	it("reads a core tree's wiring from its self-plugin file, then its settings (#2445, #2572)", () => {
		settings({ Bash: group("Write", 1, 100) });
		selfPlugin({ Bash: group("Bash", 2, 300) });
		expect(readTools().Bash.bytes).toBe(700);
	});

	it("picks up a wholly new matcher group without any list being edited", () => {
		settings({ Bash: group("Bash", 1, 1000) });
		expect(Object.keys(readTools())).toEqual(["Bash"]);
		settings({
			Bash: group("Bash", 1, 1000),
			NotebookEdit: group("NotebookEdit", 1, 1000),
		});
		expect(Object.keys(readTools()).sort()).toEqual(["Bash", "NotebookEdit"]);
	});

	it("stays silent under --notify while every cap holds", () => {
		settings({ Bash: group("Bash", 2, 1000) });
		const r = run("--notify");
		expect(r.stdout.trim()).toBe("");
		expect(r.stderr.trim()).toBe("");
	});

	it("speaks under --notify once a group is over cap", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		expect(run("--notify").stdout).toContain("PreToolUse BASH OVER CAP");
	});
});

describe("a rule fragment over RULE_CAP on its own", () => {
	const readFragmentFindings = () => readFindings("OVER-FRAGMENT");

	it("warns, and only warns, rather than going BROKEN, recording the fragment, its total and the cap, and naming the guard", () => {
		fragment("rule-whale", RULE_CAP + 1);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		const [finding] = readFragmentFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("fragment:rule-whale");
		expect(finding.total).toBe(RULE_CAP + 1);
		expect(finding.cap).toBe(RULE_CAP);
		expect(finding.message).toContain("guard-whale.js");
	});

	it("excludes the over-cap fragment from the group it never reaches", () => {
		fragment("rule-whale", RULE_CAP + 1);
		fragment("rule-minnow", 10);
		guard("guard-whale.js", ["rule-whale", "rule-minnow"]);
		settings({ Bash: ["guard-whale.js"] });
		const t = readTools();
		expect(t.Bash.bytes).toBe(10);
		expect(t.Bash.ids).toEqual(["rule-minnow"]);
	});

	it("names every guard that reaches the same over-cap fragment", () => {
		fragment("rule-whale", RULE_CAP + 1);
		guard("guard-a.js", ["rule-whale"]);
		guard("guard-b.js", ["rule-whale"]);
		settings({ Bash: ["guard-a.js"], Write: ["guard-b.js"] });
		expect(readFragmentFindings()).toHaveLength(1);
		expect(readFragmentFindings()[0].message).toContain("guard-a.js");
		expect(readFragmentFindings()[0].message).toContain("guard-b.js");
	});

	it("speaks under --notify", () => {
		fragment("rule-whale", RULE_CAP + 1);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		expect(run("--notify").stdout).toContain("RULE FRAGMENT OVER CAP");
	});
});

describe("BROKEN, never a vacuous pass", () => {
	it("is BROKEN when a wired guard will not read, naming the guard", () => {
		settings({ Bash: ["guard-absent.js"] });
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("guard-absent.js");
	});

	it("is BROKEN when an injection names a fragment the store lacks", () => {
		guard("guard-bash-0.js", ["rule-missing"]);
		settings({ Bash: ["guard-bash-0.js"] });
		expect(run("--json").json().outcome).toBe("BROKEN");
	});

	it("is BROKEN when RULE_CAP cannot be read", () => {
		settings({ Bash: group("Bash", 1, 1000) });
		fs.rmSync(path.join(dir, "scripts", "lib", "hook-limits.js"));
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("RULE_CAP");
	});

	it("is BROKEN when .claude/settings.json will not parse, naming the file", () => {
		settings({}, "{ this is not json");
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain(".claude/settings.json");
	});

	it("is BROKEN when the PreToolUse key is not a list, naming the key", () => {
		settings(
			{},
			JSON.stringify({ hooks: { PreToolUse: { matcher: "Bash" } } }),
		);
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("PreToolUse");
	});

	it("names the guard whose injection cannot be resolved", () => {
		guard("guard-bash-0.js", ["rule-missing"]);
		settings({ Bash: ["guard-bash-0.js"] });
		expect(run("--json").json().summary).toContain("scripts/guard-bash-0.js");
	});

	it("is not BROKEN when there is no settings file at all", () => {
		const r = run("--json");
		expect(r.json().outcome).toBe("OK");
		expect(r.json().session.tools).toEqual({});
	});

	it("needs no RULE_CAP source when nothing is wired on PreToolUse", () => {
		fs.rmSync(path.join(dir, "scripts", "lib", "hook-limits.js"));
		settings({});
		expect(run("--json").json().outcome).toBe("OK");
	});
});

describe("the direction gate over an over-cap group", () => {
	function envelope(bytes: number) {
		settings({ Bash: group("Bash", OVER_N, Math.round(bytes / OVER_N)) });
		return run("--json").json();
	}

	it("refuses a commit that raises an already-over-cap group, naming the group", () => {
		const baseline = envelope(OVER_TOTAL);
		const staged = envelope(OVER_TOTAL + 5000);
		const r = readDirection(staged, baseline);
		expect(r.code).toBe(1);
		expect(r.out).toContain("PreToolUse Bash");
	});

	it("passes an over-cap group this commit did not raise", () => {
		const baseline = envelope(OVER_TOTAL);
		const staged = envelope(OVER_TOTAL);
		expect(readDirection(staged, baseline).code).toBe(0);
	});

	it("passes a commit that sheds from an over-cap group", () => {
		const baseline = envelope(OVER_TOTAL + 5000);
		const staged = envelope(OVER_TOTAL);
		expect(readDirection(staged, baseline).code).toBe(0);
	});
});

describe("the direction gate over an over-cap fragment", () => {
	function envelope(bytes: number) {
		fragment("rule-whale", bytes);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		return run("--json").json();
	}

	it("refuses a commit that grows an already-over-cap fragment, naming the fragment", () => {
		const baseline = envelope(RULE_CAP + 100);
		const staged = envelope(RULE_CAP + 200);
		const r = readDirection(staged, baseline);
		expect(r.code).toBe(1);
		expect(r.out).toContain('"rule-whale"');
	});

	it("passes an over-cap fragment this commit did not grow", () => {
		const baseline = envelope(RULE_CAP + 100);
		const staged = envelope(RULE_CAP + 100);
		expect(readDirection(staged, baseline).code).toBe(0);
	});

	it("passes a commit that shrinks an over-cap fragment", () => {
		const baseline = envelope(RULE_CAP + 200);
		const staged = envelope(RULE_CAP + 100);
		expect(readDirection(staged, baseline).code).toBe(0);
	});
});

function contextBudgetMeasure(
	item: unknown,
	key: string,
	envelope: Record<string, unknown>,
) {
	const { measure: m } = PROFILES["context-budget"];
	if (!m) throw new Error("the context-budget profile defines no measure");
	return m(item, key, envelope);
}

describe("the profile's measurement of a session surface", () => {
	it("reads the tool's bytes out of the envelope", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		const envelope = run("--json").json();
		const [finding] = readSessionFindings();
		expect(contextBudgetMeasure(finding, "findings", envelope)).toBe(
			OVER_TOTAL,
		);
	});

	it("measures nothing for a surface no envelope key carries", () => {
		settings({ Bash: group("Bash", 1, 1000) });
		const envelope = run("--json").json();
		expect(
			contextBudgetMeasure(
				{ surface: "session:Nonesuch" },
				"findings",
				envelope,
			),
		).toBeUndefined();
		expect(
			contextBudgetMeasure(
				{ tag: "UNPARSEABLE-SETTINGS" },
				"findings",
				envelope,
			),
		).toBeUndefined();
	});

	it("reads an over-cap fragment's bytes out of the envelope", () => {
		fragment("rule-whale", RULE_CAP + 1);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		const envelope = run("--json").json();
		expect(
			contextBudgetMeasure(
				{ surface: "fragment:rule-whale" },
				"findings",
				envelope,
			),
		).toBe(RULE_CAP + 1);
		expect(
			contextBudgetMeasure(
				{ surface: "fragment:no-such-id" },
				"findings",
				envelope,
			),
		).toBeUndefined();
	});

	it("reads the baseline half for a fragment that has not yet breached", () => {
		fragment("rule-whale", RULE_CAP - 1);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		const before = run("--json").json();
		expect(before.session.overCap).toEqual([]);
		expect(
			contextBudgetMeasure(
				{ surface: "fragment:rule-whale" },
				"findings",
				before,
			),
		).toBe(RULE_CAP - 1);

		fragment("rule-whale", RULE_CAP + 1);
		const after = run("--json").json();
		expect(
			contextBudgetMeasure(
				{ surface: "fragment:rule-whale" },
				"findings",
				after,
			),
		).toBe(RULE_CAP + 1);
	});
});

describe("the shared rule-emission ratchet", () => {
	it("passes and reports the cap and the summed total while under cap", () => {
		const total = ratchetTotal(RATCHET_CAP - 1);
		expect(readRatchetFindings()).toEqual([]);
		expect(run("--json").json().session.ratchet).toEqual({
			cap: RATCHET_CAP,
			total,
		});
	});

	it("warns on the union across tools even though no single tool is over SESSION_CAP, recording the ratchet, its total and the cap", () => {
		const total = ratchetTotal(RATCHET_CAP + 2);
		expect(readSessionFindings()).toEqual([]);
		const [finding] = readRatchetFindings();
		expect(finding.surface).toBe("rule-ratchet");
		expect(finding.total).toBe(total);
		expect(finding.cap).toBe(RATCHET_CAP);
	});

	it("counts an id reachable from several tools once, not once per tool", () => {
		fragment("rule-shared", 1000);
		guard("guard-shared.js", ["rule-shared"]);
		settings({ Write: ["guard-shared.js"], Edit: ["guard-shared.js"] });
		expect(run("--json").json().session.ratchet.total).toBe(1000);
	});

	it("raises exactly one finding for the ratchet, not one per tool", () => {
		ratchetTotal(RATCHET_CAP + 2);
		expect(readRatchetFindings()).toHaveLength(1);
	});

	it("headlines a ratchet exactly on the cap as AT CAP, not OVER CAP", () => {
		ratchetTotal(RATCHET_CAP);
		const r = run("--notify");
		expect(r.stdout).toContain("RULE-EMISSION RATCHET AT CAP");
		expect(r.stdout).toContain("landing exactly on it");
		expect(r.stdout).not.toContain("RATCHET OVER CAP");
		expect(readRatchetFindings()[0].over).toBe(0);
	});
});

describe("the direction gate over the shared ratchet", () => {
	const over = RATCHET_CAP + 1;
	const higher = over + RATCHET_TOOLS.length * Math.floor(RULE_CAP / 2);
	const ratchetEnvelope = (total: number) => {
		ratchetTotal(total);
		return run("--json").json();
	};

	it("refuses a commit that raises an already-over-ratchet total, naming it as the total unioned across every tool", () => {
		const baseline = ratchetEnvelope(over);
		const staged = ratchetEnvelope(higher);
		const r = readDirection(staged, baseline);
		expect(r.code).toBe(1);
		expect(r.out).toContain("unioned across every tool");
	});

	it("passes an over-ratchet total this commit did not raise", () => {
		const baseline = ratchetEnvelope(over);
		const staged = ratchetEnvelope(over);
		expect(readDirection(staged, baseline).code).toBe(0);
	});

	it("passes a commit that sheds from an over-ratchet total", () => {
		const baseline = ratchetEnvelope(higher);
		const staged = ratchetEnvelope(over);
		expect(readDirection(staged, baseline).code).toBe(0);
	});
});

describe("this repo's own figures", () => {
	const live = (): {
		session: { tools: Record<string, unknown> };
		findings: { tag: string; surface: string }[];
	} =>
		JSON.parse(
			runInProcess(SCRIPT, ["--root", ROOT, "--json"], {
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: ROOT,
					WFC_MODULES: undefined,
				},
			}).stdout,
		);

	it("agrees with its own arithmetic on every group", () => {
		const j = live();
		const over = Object.entries(j.session.tools)
			.filter(([, g]) => (g as { bytes: number }).bytes >= SESSION_CAP)
			.map(([tool]) => `session:${tool}`)
			.sort();
		const raised = j.findings
			.filter((f: { tag: string }) => f.tag === "OVER-SESSION")
			.map((f: { surface: string }) => f.surface)
			.sort();
		expect(raised).toEqual(over);
		for (const g of Object.values(j.session.tools) as {
			bytes: number;
			ids: string[];
			guards: { bytes: number; ids: string[] }[];
		}[]) {
			expect(g.bytes).toBeLessThanOrEqual(
				g.guards.reduce((n, x) => n + x.bytes, 0),
			);
			expect(new Set(g.ids).size).toBe(g.ids.length);
		}
	});

	it("is under the session cap on every PreToolUse tool", () => {
		const j = live();
		const over = Object.entries(j.session.tools)
			.filter(([, g]) => (g as { bytes: number }).bytes >= SESSION_CAP)
			.map(([tool, g]) => `${tool} at ${(g as { bytes: number }).bytes} B`);
		expect(over).toEqual([]);
	});
});
