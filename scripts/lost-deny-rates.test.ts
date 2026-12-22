// @vitest-environment node

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	addGuard,
	buildDenyRecord,
	buildFixtureRoot,
	buildLostRecord,
	callRecord,
	cli,
	corpusDir,
	ROOT,
	report,
	reportAt,
	SETTINGS,
	tempDir,
	text,
} from "./lib/lost-deny-rates-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { buildBashCall, buildToolCall } from "./lib/transcript-testkit.ts";

const SCRIPT = resolve(__dirname, "lost-deny-rates.js");

const rowOf = (
	r: ReturnType<typeof cli>,
	guard: string,
): Record<string, unknown> =>
	r.json().rows.find((row: { guard: string }) => row.guard === guard);

function buildMultiDenyRecord(
	uuid: string,
	parts: Array<{ toolUseId: string | null; text: string }>,
	at = "2026-09-01T00:00:00.000Z",
) {
	return {
		type: "user",
		uuid,
		timestamp: at,
		message: {
			content: parts.map((p) => ({
				type: "tool_result",
				is_error: true,
				...(p.toolUseId === null ? {} : { tool_use_id: p.toolUseId }),
				content: p.text,
			})),
		},
	};
}

describe("the deny rate's Wilson interval, as a row reports it", () => {
	function sample(hits: number, n: number) {
		const records: unknown[] = [];
		for (let i = 0; i < n; i++) records.push(callRecord(`git log -${i}`));
		for (let i = 0; i < hits; i++)
			records.push(buildDenyRecord(`u${i}`, "REFUSED"));
		return records;
	}

	it("is null with no observations, never a zero rate", () => {
		expect(report([]).row()).toMatchObject({
			population: 0,
			ratePct: null,
			rateLowPct: null,
			rateHighPct: null,
			expected: null,
		});
	});

	it("puts a zero numerator's interval above zero", () => {
		const row = report(sample(0, 1000)).row();
		expect(row.ratePct).toBe(0);
		expect(row.rateLowPct).toBe(0);
		expect(row.rateHighPct).toBeGreaterThan(0);
	});

	it("reproduces a published census row to two decimals", () => {
		const row = report(sample(255, 16_057)).row();
		expect(row).toMatchObject({ denies: 255, population: 16_057 });
		expect(row.ratePct).toBeCloseTo(1.588, 3);
		expect(row.rateLowPct).toBeCloseTo(1.41, 2);
		expect(row.rateHighPct).toBeCloseTo(1.79, 2);
	});

	it("clamps a saturated proportion to 100%", () => {
		const row = report(sample(10, 10)).row();
		expect(row.ratePct).toBe(100);
		expect(row.rateHighPct).toBe(100);
		expect(text(ROOT, sample(10, 10))).toContain("100.0000 [72.25-100.00]");
	});
});

describe("the --since/--until window", () => {
	const root = buildFixtureRoot(SETTINGS);
	const { timestamp: _dropped, ...undated } = buildLostRecord(
		"denier.sh",
		"tu1",
		"2026-09-01T00:00:00.000Z",
	);

	it("keeps everything where no window is given, undated included", () => {
		const r = cli(root, [undated], "--json");
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh").lost).toBe(1);
		expect(r.json().corpus.undated).toBe(0);
	});

	it("excludes an undated record from a window rather than guessing", () => {
		const r = cli(
			root,
			[undated],
			"--json",
			"--until",
			"2026-09-05T00:00:00.000Z",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh").lost).toBe(0);
		expect(r.json().corpus.undated).toBe(1);
	});

	it("cuts at both ends", () => {
		const r = cli(
			root,
			[
				buildLostRecord("denier.sh", "tu1", "2026-08-14T23:59:59.999Z"),
				buildLostRecord("denier.sh", "tu2", "2026-08-15T00:00:00.000Z"),
				buildLostRecord("denier.sh", "tu3", "2026-09-05T00:00:00.001Z"),
			],
			"--json",
			"--since",
			"2026-08-15T00:00:00.000Z",
			"--until",
			"2026-09-05T00:00:00.000Z",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh").lost).toBe(1);
		expect(r.json().corpus).toMatchObject({
			first: "2026-08-15T00:00:00.000Z",
			last: "2026-08-15T00:00:00.000Z",
		});
	});

	it("reads --until half-open, excluding a record stamped on it", () => {
		const r = cli(
			root,
			[
				buildLostRecord("denier.sh", "tu1", "2026-09-04T23:59:59.999Z"),
				buildLostRecord("denier.sh", "tu2", "2026-09-05T00:00:00.000Z"),
			],
			"--json",
			"--until",
			"2026-09-05",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh").lost).toBe(1);
	});

	it("converts a +08:00 bound to UTC and compares corpus timestamps as instants", () => {
		const r = cli(
			root,
			[
				buildLostRecord("denier.sh", "tu1", "2026-08-14T15:59:59.999Z"),
				buildLostRecord("denier.sh", "tu2", "2026-08-14T16:00:00Z"),
			],
			"--json",
			"--since",
			"2026-08-15T00:00:00+08:00",
			"--until",
			"2026-09-05T00:00:00Z",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh").lost).toBe(1);
		expect(r.json().corpus.window).toEqual({
			since: "2026-08-14T16:00:00.000Z",
			until: "2026-09-05T00:00:00.000Z",
		});
	});

	it("refuses a zoneless time with the shared text, naming the flag", () => {
		const r = cli(root, [undated], "--until", "2026-09-05T00:00:00");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--until takes an RFC 3339 time with its offset",
		);
	});
});

describe("the needle registry, as a run reads it", () => {
	it("keys on the basename, dropping the arguments guardKey carries", () => {
		const root = buildFixtureRoot(SETTINGS, {
			guards: {
				"denier.sh stop": {
					needles: [{ id: "a", kind: "deny", text: "REFUSED" }],
				},
			},
		});
		const r = cli(
			root,
			[callRecord("git status"), buildDenyRecord("u1", "REFUSED")],
			"--json",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh")).toMatchObject({
			denies: 1,
			population: 1,
			ratePct: 100,
		});
	});

	it("gives a guard outside the scope's trigger table no row and no count", () => {
		const r = cli(
			buildFixtureRoot(SETTINGS),
			[callRecord("git status"), buildDenyRecord("u1", "never read")],
			"--json",
		);
		expect(r.status).toBe(0);
		expect(r.json().rows.map((row: { guard: string }) => row.guard)).toEqual([
			"denier.sh",
		]);
		expect(rowOf(r, "denier.sh")).toMatchObject({ denies: 0, spoke: 0 });
	});

	it("survives a registry with no guards key", () => {
		const r = cli(
			buildFixtureRoot(SETTINGS, {}),
			[callRecord("git status")],
			"--json",
		);
		expect(r.status).toBe(0);
		expect(rowOf(r, "denier.sh")).toMatchObject({
			population: 1,
			noDenyNeedle: true,
			ratePct: null,
		});
	});
});

describe("lost denies", () => {
	it("counts one per guard record and dedupes the CALL, not the record", () => {
		const { row, corpus } = report([
			buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"),
			buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:01.000Z"),
			buildLostRecord("denier.sh", "tu2", "2026-09-02T00:00:00.000Z"),
		]);
		expect(row().lost).toBe(3);
		expect(corpus.lostCalls).toBe(2);
	});

	it("tracks the loss window's ends", () => {
		const { corpus } = report([
			buildLostRecord("denier.sh", "tu2", "2026-09-02T00:00:00.000Z"),
			buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"),
		]);
		expect(corpus.first).toBe("2026-09-01T00:00:00.000Z");
		expect(corpus.last).toBe("2026-09-02T00:00:00.000Z");
	});

	it("ignores a hook failure on an event that cannot deny", () => {
		const rec = buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z");
		rec.attachment.hookEvent = "PostToolUse";
		const { row, corpus } = report([rec]);
		expect(row().lost).toBe(0);
		expect(corpus.lostCalls).toBe(0);
	});

	it("ignores a guard with no row — a warn-only hook cannot lose a deny", () => {
		const { rows, corpus } = report([
			buildLostRecord("warner.sh", "tu1", "2026-09-01T00:00:00.000Z"),
		]);
		expect(rows.map((r) => [r.guard, r.lost])).toEqual([["denier.sh", 0]]);
		expect(corpus.lostCalls).toBe(0);
	});

	it("excludes a loss outside the window", () => {
		const { row } = report(
			[
				buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"),
				buildLostRecord("denier.sh", "tu2", "2026-09-09T00:00:00.000Z"),
			],
			"--until",
			"2026-09-05T00:00:00.000Z",
		);
		expect(row().lost).toBe(1);
	});
});

describe("deny events — one per CALL", () => {
	it("counts one call however many needles it trips", () => {
		const { row } = report([
			buildDenyRecord(
				"u1",
				"REFUSED — not on this branch, and you may want to stop",
			),
		]);
		expect(row()).toMatchObject({ denies: 1, spoke: 1 });
	});

	it("counts two parallel denied calls in one record as two, not one — mantahostels#3307", () => {
		const { row } = report([
			buildMultiDenyRecord("u1", [
				{ toolUseId: "tu1", text: "REFUSED" },
				{ toolUseId: "tu2", text: "not on this branch" },
			]),
		]);
		expect(row().denies).toBe(2);
	});

	it("counts a call the harness named on its tool_result, not the record's uuid — mantahostels#3311", () => {
		const { row } = report([
			buildDenyRecord("u1", "REFUSED", "2026-09-01T00:00:00.000Z", "tu1"),
			buildDenyRecord("u2", "REFUSED again", "2026-09-01T00:00:00.000Z", "tu1"),
			buildDenyRecord("u3", "REFUSED", "2026-09-01T00:00:00.000Z", "tu2"),
		]);
		expect(row().denies).toBe(2);
	});

	it("takes a hook attachment's own toolUseID as the call", () => {
		const buildFire = (uuid: string) => ({
			type: "user",
			uuid,
			timestamp: "2026-09-01T00:00:00.000Z",
			attachment: {
				type: "hook_success",
				command: "bash scripts/denier.sh",
				stdout: "REFUSED",
				toolUseID: "tu1",
			},
		});
		expect(report([buildFire("u1"), buildFire("u2")]).row().denies).toBe(1);
	});

	it("still counts a deny whose tool_result carries no id, on the record's uuid", () => {
		const idless = (uuid: string) =>
			buildDenyRecord(uuid, "REFUSED", "2026-09-01T00:00:00.000Z", null);
		expect(report([idless("u1"), idless("u1")]).row().denies).toBe(1);
		expect(report([idless("u1"), idless("u2")]).row().denies).toBe(2);
	});

	it("credits an id-less denied result to every call id its record carries, never only the first — mantahostels#3307", () => {
		const { row } = report([
			buildMultiDenyRecord("u1", [
				{ toolUseId: "tu1", text: "allowed" },
				{ toolUseId: "tu2", text: "allowed" },
				{ toolUseId: null, text: "REFUSED" },
			]),
		]);
		expect(row().denies).toBe(2);
	});

	it("credits only the parallel call whose own result matched — mantahostels#3311", () => {
		const { row } = report([
			buildMultiDenyRecord("u1", [
				{ toolUseId: "tu1", text: "REFUSED" },
				{ toolUseId: "tu2", text: "allowed, nothing here" },
			]),
		]);
		expect(row()).toMatchObject({ denies: 1, spoke: 1 });
	});

	it("separates a warn-only fire from a deny", () => {
		const { row } = report([
			buildDenyRecord("u1", "you may want to reconsider"),
		]);
		expect(row()).toMatchObject({ denies: 0, spoke: 1 });
	});

	it("does not read a mention as a fire — a `cat` of the guard is not a deny", () => {
		const { row } = report([
			{
				type: "user",
				timestamp: "2026-09-01T00:00:00.000Z",
				uuid: "u1",
				toolUseResult: {
					stdout:
						'echo \'{"permissionDecision":"deny","permissionDecisionReason":"REFUSED"}\'',
				},
			},
		]);
		expect(row()).toMatchObject({ denies: 0, spoke: 0 });
	});
});

describe("the true population", () => {
	it("counts every routed call, silent allows included", () => {
		const { row } = report([
			callRecord("git status"),
			callRecord("git log"),
			callRecord("ls"),
			{
				type: "assistant",
				timestamp: "2026-09-01T00:00:00.000Z",
				message: {
					content: [
						{
							type: "tool_use",
							name: "Read",
							input: { command: "git status" },
						},
					],
				},
			},
		]);
		expect(row().population).toBe(2);
	});

	it("counts a call the guard was LOST on — the loss is not an absence", () => {
		const { row } = report([
			buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"),
			callRecord("git status"),
		]);
		expect(row().population).toBe(1);
	});
});

describe("the staleness check against lib/guard-deny-rates.js", () => {
	function unpinnedFor(name: string, body: string, scope: string) {
		const root = buildFixtureRoot(
			{
				hooks: {
					PreToolUse: [
						{ matcher: "Bash", hooks: [{ command: `scripts/${name}` }] },
					],
				},
			},
			{},
		);
		addGuard(root, name, body);
		const { corpus, rows } = reportAt(root, [], "--scope", scope);
		expect(rows.map((r) => r.guard)).toEqual([name]);
		return corpus.unpinned;
	}

	it("names a deny-capable guard the pinned table has no row for", () => {
		expect(
			unpinnedFor(
				"guard-not-a-real-guard.sh",
				'echo \'{"permissionDecision":"deny"}\'',
				"deny",
			),
		).toEqual(["guard-not-a-real-guard.sh"]);
	});

	it("passes over a guard that cannot deny, which that table never pins", () => {
		expect(
			unpinnedFor(
				"guard-not-a-real-guard.sh",
				'echo \'{"additionalContext":"hm"}\'',
				"nondeny",
			),
		).toEqual([]);
	});

	it("names the guards the pinned table has no row for in the text", () => {
		const out = text(ROOT, []);
		expect(out).toContain(
			"STALE: lib/guard-deny-rates.js has no row for 1 deny-capable guard(s):",
		);
		expect(out).toContain("      denier.sh");
	});
});

describe("a dispatcher's cores, each its own guard — #3424", () => {
	function dispatcherRoot() {
		const root = buildFixtureRoot(
			{
				hooks: {
					PreToolUse: [
						{
							matcher: "Bash|Read",
							hooks: [{ command: "node scripts/guard-dispatch.js" }],
						},
					],
				},
			},
			{
				guards: {
					"guard-dispatch.js": {
						needles: [
							{ id: "g", core: "core-git", kind: "deny", text: "GIT REFUSED" },
						],
					},
				},
			},
		);
		mkdirSync(join(root, "scripts", "lib"));
		const lib = (file: string, body: string) =>
			writeFileSync(join(root, "scripts", "lib", file), body);
		lib(
			"guard-cores.json",
			JSON.stringify({
				PreToolUse: [
					{
						name: "core-git",
						core: "core-git.js",
						tools: "Bash",
						failure: "open",
						if: ["Bash(git *)"],
					},
					{
						name: "core-any",
						core: "core-any.js",
						tools: "Bash|Read",
						failure: "open",
					},
					{
						name: "core-warn",
						core: "core-warn.js",
						tools: "Bash",
						failure: "open",
					},
				],
			}),
		);
		const denier = "module.exports = { judge: () => ({ deny: 'no' }) };\n";
		lib("core-git.js", denier);
		lib("core-any.js", denier);
		lib(
			"core-warn.js",
			"module.exports = { judge: () => ({ context: 'hm' }) };\n",
		);
		return root;
	}
	const dispatched = dispatcherRoot();
	const lost = (id: string) =>
		buildLostRecord("guard-dispatch.js", id, "2026-09-01T00:00:00.000Z");

	it("lists each deny-capable core on its own tools and if clauses, never the dispatcher", () => {
		const r = cli(dispatched, [], "--triggers");
		expect(r.status).toBe(0);
		expect(r.json()).toEqual([
			{
				guard: "core-any",
				via: "guard-dispatch.js",
				denyCapable: true,
				matchers: ["Bash|Read"],
				conditions: [],
				unconditionalMatchers: ["Bash|Read"],
				unknown: null,
			},
			{
				guard: "core-git",
				via: "guard-dispatch.js",
				denyCapable: true,
				matchers: ["Bash"],
				conditions: ["Bash(git *)"],
				unconditionalMatchers: [],
				unknown: null,
			},
		]);
	});

	it("counts a core's population as the dispatcher admits it, a compound command split", () => {
		const { row } = reportAt(dispatched, [
			buildBashCall("ls && git push", "c1"),
			buildBashCall("ls", "c2"),
			buildToolCall("Read", { file_path: "/x" }, "c3"),
		]);
		expect(row("core-git").population).toBe(1);
		expect(row("core-any").population).toBe(3);
	});

	it("credits a killed dispatcher call to each core that routes it", () => {
		const { row, corpus } = reportAt(dispatched, [
			buildBashCall("git status", "c1"),
			buildBashCall("ls", "c2"),
			lost("c1"),
			lost("c2"),
		]);
		expect(row("core-git").lost).toBe(1);
		expect(row("core-any").lost).toBe(2);
		expect(corpus.lostCalls).toBe(2);
		expect(corpus.unresolved).toBe(0);
	});

	it("counts a dispatcher loss whose call is not in its transcript as unresolved, and warns", () => {
		const { row, corpus } = reportAt(dispatched, [lost("gone")]);
		expect(row("core-any").lost).toBe(0);
		expect(corpus.unresolved).toBe(1);
		expect(text(dispatched, [lost("gone")])).toContain(
			"1 guard-dispatch.js failure record(s) name a call their transcript does not hold",
		);
	});

	it("counts a core's deny needle as that core's deny", () => {
		const { row } = reportAt(dispatched, [
			buildBashCall("git push", "c1"),
			buildDenyRecord("u1", "GIT REFUSED", undefined, "c1"),
		]);
		expect(row("core-git").denies).toBe(1);
		expect(row("core-any").denies).toBe(0);
	});

	it("credits a loss inside the window to a call made before it", () => {
		const { row, corpus } = reportAt(
			dispatched,
			[
				buildBashCall("ls", "c1", { timestamp: "2026-08-31T23:59:59.000Z" }),
				lost("c1"),
			],
			"--since",
			"2026-09-01",
		);
		expect(row("core-any").lost).toBe(1);
		expect(corpus.unresolved).toBe(0);
	});

	it("drops a core the host's config disables", () => {
		const root = dispatcherRoot();
		mkdirSync(join(root, ".claude"));
		writeFileSync(
			join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, disabled: ["core-git"] }),
		);
		const r = cli(root, [], "--triggers");
		expect(r.json().map((t: { guard: string }) => t.guard)).toEqual([
			"core-any",
		]);
	});

	it("names the unpinned cores as stale, not the dispatcher", () => {
		const { corpus } = reportAt(dispatched, []);
		expect(corpus.unpinned).toEqual(["core-any", "core-git"]);
	});

	it("buckets a dispatcher failure as deny-capable where one of its cores can deny", () => {
		const r = cli(dispatched, [lost("c1")], "--json", "--failures");
		expect(r.json().failures.rows).toMatchObject([
			{ bucket: "PreToolUse, deny-capable", records: 1 },
		]);
	});
});

describe("a transcript it could not open", () => {
	function shutRun(...args: string[]) {
		const dir = tempDir("ldr-shut-corpus-");
		writeFileSync(
			join(dir, "t.jsonl"),
			`${JSON.stringify(buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"))}\n`,
		);
		const shut = join(dir, "shut.jsonl");
		writeFileSync(shut, "{}\n");
		chmodSync(shut, 0o000);
		const r = runInProcess(SCRIPT, ["--dir", dir, ...args], {
			env: { WFC_LOST_DENY_ROOT: ROOT },
		});
		chmodSync(shut, 0o600);
		expect(r.status).toBe(0);
		return r.stdout;
	}

	it("counts it unreadable, not scanned, and still reads the rest", () => {
		const { corpus, rows } = JSON.parse(shutRun("--json"));
		expect(corpus).toMatchObject({ scanned: 1, unreadable: 1, lostCalls: 1 });
		expect(
			rows.find((r: { guard: string }) => r.guard === "denier.sh").lost,
		).toBe(1);
	});

	it("names the file in the text", () => {
		const out = shutRun();
		expect(out).toContain("1 of 2 transcripts read, 1 unreadable");
		expect(out).toMatch(/shut\.jsonl/);
	});
});

describe("the needles file, refused in one sentence", () => {
	it("reports a missing file as one sentence, not a thrown stack", () => {
		const root = buildFixtureRoot(SETTINGS, null);
		const r = cli(root, []);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`cannot read ${join(root, "scripts", "guard-fire-needles.json")}`,
		);
		expect(r.stderr).not.toMatch(/\n\s+at /);
	});

	it("reports malformed JSON as one sentence, not a thrown stack", () => {
		const root = buildFixtureRoot(SETTINGS);
		writeFileSync(
			join(root, "scripts", "guard-fire-needles.json"),
			"{not json",
		);
		const r = cli(root, []);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("guard-fire-needles.json is not valid JSON");
		expect(r.stderr).not.toMatch(/\n\s+at /);
	});
});

// code-edges loads: ../hooks/hooks.json
// code-edges loads: lib/guard-cores.json
describe("in an adopter whose hooks come from the plugin", () => {
	function runInHost(host: string, ...args: string[]) {
		return runInProcess(SCRIPT, args, {
			env: { CLAUDE_PROJECT_DIR: host },
		});
	}
	const guards = (stdout: string) =>
		JSON.parse(stdout).map((r: { guard: string }) => r.guard);

	it("reports a deny-capable guard registered only in hooks.json", () => {
		const host = tempDir("ldr-host-");
		mkdirSync(join(host, ".claude"));
		writeFileSync(join(host, ".claude", "settings.json"), "{}");
		const { status, stdout } = runInHost(host, "--triggers");
		expect(status).toBe(0);
		expect(guards(stdout)).toContain("guard-wait-loop");
	});

	it("exits 2 off a host settings.json that is not valid JSON", () => {
		const host = tempDir("ldr-host-");
		mkdirSync(join(host, ".claude"));
		writeFileSync(join(host, ".claude", "settings.json"), "not json");
		const { status, stderr } = runInHost(host, "--triggers");
		expect(status).toBe(2);
		expect(stderr).toContain("settings.json is not valid JSON");
	});

	it("still reports them where the host has no settings.json at all", () => {
		const host = tempDir("ldr-host-");
		const { status, stdout, stderr } = runInHost(host, "--triggers");
		expect(status).toBe(0);
		expect(stderr).toContain("settings.json is absent");
		expect(guards(stdout)).toContain("guard-wait-loop");
	});

	it("reads the needles from the plugin too, so a full run in an empty host counts", () => {
		const host = tempDir("ldr-host-");
		const { status, stdout } = runInHost(host, "--dir", corpusDir, "--json");
		expect(status).toBe(0);
		const rows: { guard: string }[] = JSON.parse(stdout).rows;
		expect(rows.map((r) => r.guard)).toContain("guard-wait-loop");
	});
});
