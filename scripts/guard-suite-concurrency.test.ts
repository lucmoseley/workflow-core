// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailOpenLog } from "./guard-log-fixture.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { isAdmitted, readManifest } from "./lib/guard-cores.js";
import {
	writeEndedMalformedRun,
	writeHeadlessRun,
} from "./lib/headless-runs-testkit.ts";
import {
	buildEarlyoomReadingLine,
	buildEarlyoomSignalLine,
	ONE_BOOT_DASHED,
	writeJournalctl,
} from "./lib/journalctl-fake.ts";
import { chargeMb } from "./lib/launch-charge.js";
import { buildMeminfo } from "./lib/meminfo-fake.ts";
import { armTripwire } from "./lib/peak-tripwire.js";
import {
	buildBashPayload,
	dispatchCoreOutput,
	guardDirs,
	runDispatchCore,
} from "./lib/pretool-guard-testkit.ts";
import { writePsStub } from "./lib/ps-stub.ts";
import { buildReadGraphTree } from "./lib/repo-tree-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { rungMb } from "./lib/suite-ladder.js";
import { ensureProof } from "./lib/verdict-probe.js";

const CORE = "guard-suite-concurrency";

const ROOMY_MB = 8000;

const RUNNER = "node /r/node_modules/.bin/vitest run";

const Limb = "THE QUEUE LANDER RUNS THE WHOLE SUITE ON EVERY LAND";

let dir: string;
let config: string;
let root: string;
let meminfo: string;
let quietPs: string;

beforeEach(() => {
	({ dir, config } = guardDirs("suite-concurrency-"));
	root = path.join(dir, "root");
	fs.mkdirSync(root);
	meminfo = path.join(dir, "meminfo");
	setMb(ROOMY_MB);
	quietPs = writePsStub(dir, ["sleep 1"], { name: "ps-quiet" });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const setMb = (mb: number) =>
	fs.writeFileSync(
		meminfo,
		buildMeminfo({ availableMb: mb, swapTotalMb: 0, swapFreeMb: 0 }),
	);

const psOf = (lines: string[], name: string) =>
	writePsStub(dir, lines, { name });

const markers = () => path.join(root, ".claude", "tmp", "markers");

const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
};

const buildSeams = (over: Record<string, string | undefined>) => ({
	WFC_MEMINFO: meminfo,
	WFC_PS: quietPs,
	WFC_READ_GRAPH_RENDERS: "0",
	TMPDIR: dir,
	...over,
});

const withSpawnedSuite = (body: (pid: number) => void) => {
	const suite = spawn("sleep", ["30"]);
	try {
		const queue = path.join(dir, "wfc-suite-queue");
		fs.mkdirSync(queue, { recursive: true });
		fs.writeFileSync(
			path.join(queue, `wfc-suite-queue-${suite.pid}.json`),
			JSON.stringify({
				pid: suite.pid,
				at: 0,
				admitted: true,
				spawned: true,
			}),
		);
		body(suite.pid ?? 0);
	} finally {
		suite.kill();
	}
};

const emission = (
	command: string,
	{
		session = "test",
		env = {},
	}: { session?: string; env?: Record<string, string | undefined> } = {},
) =>
	dispatchCoreOutput(CORE, buildBashPayload(command, session), {
		project: root,
		config,
		cwd: root,
		env: buildSeams(env),
	});

const raw = (
	payload: Record<string, unknown>,
	env: Record<string, string | undefined> = {},
) =>
	runDispatchCore(CORE, payload, {
		project: root,
		config,
		cwd: root,
		env: buildSeams(env),
	});

const failOpenLog = () => readFailOpenLog(config, root);

describe("each exit path", () => {
	it("refuses as `permissionDecision` JSON on exit 0, on either limb, in the documented envelope alone", () => {
		const one = psOf([RUNNER], "ps-one");
		for (const [mb, ps] of [
			[ROOMY_MB, one],
			[1000, quietPs],
		] as const) {
			setMb(mb);
			const r = raw(
				{ ...buildBashPayload("npm run test -- --changed", "test"), cwd: root },
				{ WFC_PS: ps },
			);
			expect(r.status).toBe(0);
			expect(r.stderr).toBe("");
			const out = JSON.parse(r.stdout);
			expect(Object.keys(out)).toEqual(["hookSpecificOutput"]);
			expect(Object.keys(out.hookSpecificOutput).sort()).toEqual([
				"hookEventName",
				"permissionDecision",
				"permissionDecisionReason",
			]);
			expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
			expect(
				out.hookSpecificOutput.permissionDecisionReason.split("\n")[0],
			).toBe("Run instead: npm run test -- --changed --queue");
		}
	});

	it("warns as additionalContext, refusing nothing", () => {
		setMb(1000);
		const out = emission("npm run build");
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toMatch(
			/^MemAvailable is 1000 MB, under the ~3350 MB/,
		);
	});

	it("hands a quiet launch its rule as additionalContext, refusing nothing", () => {
		const out = emission("npm run test");
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toBe(readRuleText("suite-tree-dirty"));
	});

	it("says nothing to a command that launches nothing", () => {
		expect(emission("git status")).toBeNull();
	});
});

describe("once a session, end to end", () => {
	it("says suite-tree-dirty once per session, latched under the project's markers, and again for a different session", () => {
		expect(emission("npm run test", { session: "sess-A" })).not.toBeNull();
		expect(
			fs.existsSync(
				path.join(markers(), ".rule-injected-suite-tree-dirty-main-sess-A"),
			),
		).toBe(true);
		expect(emission("npm run test", { session: "sess-A" })).toBeNull();
		expect(emission("npm run test", { session: "sess-B" })).not.toBeNull();
	});

	it("hands the memory figure with the rule's first telling alone", () => {
		const figure = `BEFORE THIS BUILD RUN, MemAvailable reads ${ROOMY_MB} MB.`;
		expect(
			emission("npm run build", { session: "sess-M" }).additionalContext,
		).toBe(`${figure}\n\n${readRuleText("memory-figure")}`);
		expect(emission("npm run build", { session: "sess-M" })).toBeNull();
		expect(
			emission("npm run test -- --full=rule-edit", { session: "sess-M" })
				.additionalContext,
		).toBe(readRuleText("suite-tree-dirty"));
		expect(
			emission("npm run build", { session: "sess-N" }).additionalContext,
		).toContain(figure);
	});

	it("leaves the rule unspent behind a warning, so the next clean launch still gets it", () => {
		expect(
			emission("npm run test:watch", { session: "sess-W" }).additionalContext,
		).toContain("This opens a WATCHER");
		setMb(100);
		emission("npm run test -- --queue", { session: "sess-W" });
		setMb(ROOMY_MB);
		expect(
			emission("npm run test", { session: "sess-W" }).additionalContext,
		).toBe(readRuleText("suite-tree-dirty"));
	});

	const limb = (session: string) =>
		emission("npm run test -- --full", {
			session,
			env: { WFC_READ_GRAPH_RENDERS: "1" },
		});

	it("draws the plain-`--full` limb once per session, under a latch of its own, and again for a different session (#181)", () => {
		expect(emission("npm run test", { session: "sess-L" })).not.toBeNull();
		expect(limb("sess-L").additionalContext).toContain(Limb);
		expect(
			fs.existsSync(
				path.join(
					markers(),
					".rule-injected-warn.full-suite-admissible-main-sess-L",
				),
			),
		).toBe(true);
		expect(limb("sess-L")).toBeNull();
		expect(limb("sess-2").additionalContext).toContain(Limb);
	});

	describe("an adopter's declared whole-suite launch (#2237)", () => {
		const Canary = "canary.test.ts";
		const Command = "npm run test";
		beforeEach(() => {
			write(
				".claude/workflow-core.json",
				JSON.stringify({ commands: { test: Command, testCanary: Canary } }),
			);
			write(
				"package.json",
				JSON.stringify({ scripts: { test: "vitest run" } }),
			);
			write(Canary, "it passes\n");
		});
		const prove = () => {
			fs.mkdirSync(markers(), { recursive: true });
			expect(
				ensureProof({
					root,
					command: Command,
					canary: Canary,
					markers: markers(),
					run: (_line, { env }) =>
						env.WFC_VERDICT_PROBE
							? { code: 1, out: ` FAIL  ${Canary}\n` }
							: { code: 0, out: "" },
				}),
			).toEqual({ state: "fresh" });
		};

		it("is handed rule:targeted-runs once per session where commands.test has a fresh verdict proof, off its own config and package.json", () => {
			prove();
			const ctx = emission(Command, { session: "sess-T" })
				.additionalContext as string;
			expect(ctx.indexOf(readRuleText("targeted-runs"))).toBe(0);
			expect(ctx).toContain(readRuleText("suite-tree-dirty"));
			expect(emission("npm test", { session: "sess-T" })).toBeNull();
		});

		it("is handed no rule:targeted-runs where no verdict proof is recorded", () => {
			const ctx = emission(Command, { session: "sess-U" })?.additionalContext;
			expect(String(ctx ?? "")).not.toContain(readRuleText("targeted-runs"));
		});
	});

	it("says nothing and logs where the payload carries no session, a latch having no key", () => {
		const r = raw(buildBashPayload("npm run test", null));
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(failOpenLog()).toContain(
			"no session_id in payload — rule injection skipped",
		);
	});
});

describe("the seams and the fail-open record (mantahostels#103 §6, mantahostels#147)", () => {
	it("allows unchecked where MemAvailable cannot be read, recording it under CLAUDE_CONFIG_DIR", () => {
		const r = raw(buildBashPayload("npm run test", "test"), {
			WFC_MEMINFO: path.join(dir, "no-such-meminfo"),
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(failOpenLog()).toContain("MemAvailable unreadable");
	});

	it("judges as if no suite ran where `ps` will not run, recording it", () => {
		setMb(1000);
		const out = emission("npm run test", {
			env: { WFC_PS: path.join(dir, "no-such-ps") },
		});
		expect(out.permissionDecisionReason).toMatch(/MemAvailable is 1000 MB/);
		expect(failOpenLog()).toContain("ps unreadable");
	});

	it("records nothing where every read lands", () => {
		setMb(1000);
		emission("npm run test -- --queue");
		expect(failOpenLog()).toBe("");
	});
});

describe("the production adapters, crossed for real", () => {
	it("reads the real /proc/meminfo and the real `ps` without faulting", () => {
		const r = raw(buildBashPayload("npm run test -- --queue", "test"), {
			WFC_MEMINFO: undefined,
			WFC_PS: undefined,
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(failOpenLog()).toBe("");
	});

	it("reads package.json's script, sending a plain-vitest `test` through queue-run.js (#1776)", () => {
		write("package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
		const out = emission("npm run test", {
			env: { WFC_PS: psOf([RUNNER], "ps-one") },
		});
		expect(out.permissionDecisionReason.split("\n")[0]).toBe(
			`Run instead: node ${coreFile("scripts/queue-run.js")} -- npm run test`,
		);
	});

	it("offers the flag on a package.json it cannot parse, and logs the fail-open", () => {
		write("package.json", "{");
		const out = emission("npm run test -- --changed", {
			env: { WFC_PS: psOf([RUNNER], "ps-one") },
		});
		expect(out.permissionDecisionReason.split("\n")[0]).toBe(
			"Run instead: npm run test -- --changed --queue",
		);
		expect(failOpenLog()).toContain("package.json is not JSON");
	});

	it("counts the host's declared suiteRunners off its config (#330)", () => {
		write(
			".claude/workflow-core.json",
			JSON.stringify({ suiteRunners: ["scripts/build-site.js"] }),
		);
		const out = emission("npm run test -- --changed", {
			env: {
				WFC_PS: psOf(["node /home/u/fb/scripts/build-site.js"], "ps-runner"),
			},
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"1 whole suite(s) already running, and the machine runs one at a time",
		);
	});

	it("refuses a declared shell runner beside a whole suite, however it is run (#8405)", () => {
		write(
			".claude/workflow-core.json",
			JSON.stringify({ suiteRunners: ["scripts/test.sh"] }),
		);
		const env = { WFC_PS: psOf([RUNNER], "ps-shell") };
		for (const command of ["sh scripts/test.sh", "scripts/test.sh"])
			expect(emission(command, { env }).permissionDecision).toBe("deny");
		expect(emission("bash -n scripts/test.sh", { env })).toBeNull();
		expect(emission("ls scripts", { env })).toBeNull();
	});

	it("prints the build rule from the store beside a running `next build` (#1733)", () => {
		const out = emission("npm run build", {
			env: {
				WFC_PS: psOf(["node /r/node_modules/.bin/next build"], "ps-build"),
			},
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			readRuleText("build-concurrency"),
		);
	});

	it("charges a spawned suite's remaining climb at a bare `tsc` (#3488)", () => {
		const tscRung = rungMb(chargeMb({ kind: "tsc" }));
		setMb(tscRung + 500);
		expect(emission("tsc --noEmit")).toBeNull();
		withSpawnedSuite(() => {
			const out = emission("tsc --noEmit");
			expect(out.permissionDecision).toBe("deny");
			expect(out.permissionDecisionReason).toContain(
				"the queues' running launches have yet to draw",
			);
		});
	});

	describe("a part-suite beside a spawned suite (#4111)", () => {
		const launch = "npm run test -- scripts/a.test.ts";
		const rungBeside = (runner: string) => {
			setMb(1000);
			const out = emission(launch, {
				env: { WFC_PS: psOf([runner], "ps-rung") },
			});
			expect(out.permissionDecision).toBe("deny");
			const floor = Number(
				/under the ~(\d+) MB/.exec(out.permissionDecisionReason)?.[1],
			);
			expect(floor).toBeGreaterThan(1000);
			return floor;
		};

		it("is judged on its rung alone where the suite is on `ps`", () => {
			withSpawnedSuite((pid) => {
				const ps = `${pid} ${RUNNER}`;
				setMb(rungBeside(ps));
				const out = emission(launch, {
					env: { WFC_PS: psOf([ps], "ps-suite") },
				});
				expect(out?.permissionDecision).not.toBe("deny");
			});
		});

		it("is charged the suite's climb while it is not yet on `ps`", () => {
			setMb(rungBeside("sleep 1"));
			expect(emission(launch)?.permissionDecision).not.toBe("deny");
			withSpawnedSuite(() => {
				const out = emission(launch);
				expect(out.permissionDecision).toBe("deny");
				expect(out.permissionDecisionReason).toContain(
					"the queues' running launches its rung does not count have yet to draw",
				);
			});
		});
	});

	const readGraphTree = defineTemplate(buildReadGraphTree);

	it("judges a real `--full` over a cold derive cache from the committed graph, without faulting (#6918)", () => {
		const tree = readGraphTree.instantiate(path.join(dir, "tree"));
		const out = dispatchCoreOutput(
			CORE,
			{
				...buildBashPayload("npm run test -- --full", "sess-real"),
				cwd: tree,
			},
			{
				project: root,
				config,
				cwd: root,
				env: buildSeams({ WFC_READ_GRAPH_RENDERS: undefined }),
			},
		);
		expect(out.additionalContext).toContain(readRuleText("suite-tree-dirty"));
		expect(out.additionalContext).toContain(Limb);
		expect(failOpenLog()).toBe("");
	});
});

describe("a part-suite after earlyoom killed a peak run's worker (#6149)", () => {
	const launch = "npm run test -- scripts/a.test.ts";
	const workerPid = 5151;
	const refill = () => path.join(dir, "refill");
	const iso = (ms: number) => new Date(ms).toISOString();
	const wired = "earlyoom journal unread: part-suites judged on the ladder";
	const tripped = "peak tripwire tripped: part-suites back on the ladder";

	function seed(headless: () => void) {
		const now = Date.now();
		write(
			".claude/tmp/markers/.test-runs.jsonl",
			Array.from({ length: 30 }, () =>
				JSON.stringify({
					kind: "named",
					wholeSlot: false,
					resolvedFiles: 1,
					startedAt: iso(now - 60 * 60 * 1000),
					memory: { peaksMiB: { sum: 400, wrapper: 200 } },
				}),
			).join("\n"),
		);
		armTripwire({
			session: "s0",
			now: now - 60_000,
			file: path.join(refill(), ".peak-tripwire.json"),
		});
		const store = path.join(refill(), ".test-run-memory");
		fs.mkdirSync(store, { recursive: true });
		fs.writeFileSync(
			path.join(store, "0.json"),
			JSON.stringify({
				at: iso(now - 5 * 60 * 1000),
				bootId: ONE_BOOT_DASHED,
				session: "abcd1234-ffff-0000",
				kind: "named",
				argv: ["scripts/b.test.ts"],
				files: ["scripts/b.test.ts"],
				fileCount: 1,
				repo: "workflow-core",
				pids: { wrapper: 10, main: 11, workers: [workerPid] },
				peaksMiB: { wrapper: 400, main: 600, worker: 2176, sum: 3200 },
				workerFile: "scripts/b.test.ts",
				sampledAt: iso(now - 1000),
				workersSeenAt: { [workerPid]: iso(now - 1000) },
				mode: "peak",
			}),
		);
		headless();
		const at = now - 10_000;
		return {
			WFC_JOURNALCTL: writeJournalctl(path.join(dir, "journal"), [
				buildEarlyoomReadingLine(at),
				buildEarlyoomSignalLine(at, workerPid, "MainThread", { rss: 2176 }),
			]),
			WFC_REFILL_DIR: refill(),
		};
	}

	const peakMb = rungMb(400) + 50;

	it.each([
		[
			"a record whose process may still run",
			() =>
				writeHeadlessRun(refill(), "0aaaaaaa", "s", {
					seat: 5,
					procStart: null,
				}),
		],
		[
			"a record that is not JSON",
			() => {
				writeHeadlessRun(refill(), "0aaaaaaa", "s");
				fs.writeFileSync(
					path.join(refill(), ".headless-runs", "0aaaaaaa", "run.json"),
					"{",
				);
			},
		],
	])(
		"is judged on the ladder where the headless store holds %s, logging the journal unread",
		(_, headless) => {
			setMb(peakMb);
			const out = emission(launch, { env: seed(headless) });
			expect(out.permissionDecision).toBe("deny");
			const log = failOpenLog();
			expect(log).toContain(wired);
			expect(log).toContain("not joined to a test run: the headless run store");
			expect(log).not.toContain(tripped);
		},
	);

	it.each([
		["a valid record", () => writeHeadlessRun(refill(), "0aaaaaaa", "s")],
		[
			"a malformed record whose process has ended",
			() => writeEndedMalformedRun(refill(), "0aaaaaaa"),
		],
	])("trips the wire where the headless store holds %s", (_, headless) => {
		setMb(peakMb);
		const out = emission(launch, { env: seed(headless) });
		expect(out.permissionDecision).toBe("deny");
		const log = failOpenLog();
		expect(log).toContain(tripped);
		expect(log).not.toContain(wired);
	});

	it("is admitted on its peak charge where the journal holds no kill", () => {
		setMb(peakMb);
		const env = seed(() => writeHeadlessRun(refill(), "0aaaaaaa", "s"));
		const out = emission(launch, {
			env: {
				...env,
				WFC_JOURNALCTL: writeJournalctl(path.join(dir, "quiet"), []),
			},
		});
		expect(out?.permissionDecision).not.toBe("deny");
	});
});

describe("the manifest row's wiring (#2303)", () => {
	const row = readManifest().PreToolUse?.find((r) => r.name === CORE);
	const reaches = (command: string, runners: string[] = []) =>
		row !== undefined &&
		isAdmitted(
			row,
			{ tool_name: "Bash", tool_input: { command } },
			{ runners: () => runners },
		);

	it("is one Bash row, failing closed (#4128)", () => {
		expect(row).toMatchObject({ tools: "Bash", failure: "closed" });
	});

	it("lets every runner it reads beyond the launch recogniser's through", () => {
		for (const command of [
			"yarn test",
			"npx vitest run",
			"pnpm test",
			"bun test",
			"make test",
			"cargo test",
			"go test ./...",
			"npx next build",
			"node_modules/.bin/tsc --noEmit",
		])
			expect([command, reaches(command)]).toEqual([command, true]);
		expect(reaches("git status")).toBe(false);
	});

	it.each([
		"py.test tests/",
		"nodejs --test a.test.js",
		"nodejs --run test",
		"node --no-warnings scripts/run-vitest.js --full",
		"node --max-old-space-size=4096 scripts/run-vitest.js",
		"nodejs scripts/run-vitest.js --full",
		"cd scripts && node run-vitest.js --full",
	])(
		"lets %s through to a core that refuses it as a launch (#8534)",
		(command) => {
			expect(reaches(command)).toBe(true);
			setMb(100);
			const out = emission(command, {
				env: { WFC_PS: psOf([RUNNER], "ps-one") },
			});
			expect(out?.permissionDecision).toBe("deny");
		},
	);

	it.each(["node --import tsx script.js", "nodejs tool.js"])(
		"lets %s through to a core that says nothing (#8534)",
		(command) => {
			expect(reaches(command)).toBe(true);
			setMb(100);
			expect(emission(command)).toBeNull();
		},
	);

	it("lets through a command naming a script the host declares (#8405)", () => {
		for (const command of ["scripts/test.sh", "sh ./scripts/test.sh a.py"]) {
			expect(reaches(command, ["scripts/test.sh"])).toBe(true);
			expect(reaches(command)).toBe(false);
		}
		expect(reaches("git status", ["scripts/test.sh"])).toBe(false);
	});
});
