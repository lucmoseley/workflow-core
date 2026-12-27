// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import {
	buildStaysLine,
	ensureProof,
	proofState,
	voidProof,
} from "./verdict-probe.js";

const CANARY = "tests/canary.test.ts";
const COMMAND = "./run-tests";

let root: string;
let markers: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "verdict-probe-"));
	markers = path.join(root, "markers");
	fs.mkdirSync(markers);
	fs.mkdirSync(path.join(root, "tests"));
	fs.writeFileSync(path.join(root, CANARY), "it fails under the probe\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function command(body: string) {
	fs.writeFileSync(path.join(root, "run-tests"), `#!/bin/sh\n${body}\n`, {
		mode: 0o755,
	});
}

function probe() {
	const s = ensureProof({ root, command: COMMAND, canary: CANARY, markers });
	return s.state === "fresh"
		? { ok: true as const }
		: { ok: false as const, clause: "clause" in s ? s.clause : s.state };
}

const CONFORMING = `if [ -n "$WFC_VERDICT_PROBE" ]; then echo " FAIL  $1 > canary"; exit 1; fi; exit 0`;

describe("the probe", () => {
	it("passes a command that fails the canary under the variable, naming it, and passes it without", () => {
		command(CONFORMING);
		expect(probe()).toEqual({
			ok: true,
		});
	});

	it("fails a command that exits 0 on a red, naming that clause", () => {
		command("exit 0");
		const r = probe();
		expect(r.ok).toBe(false);
		expect(!r.ok && r.clause).toMatch(/exits 0 on a red/);
	});

	it("fails a command that prints no failing-file line, naming that clause", () => {
		command(
			`[ -n "$WFC_VERDICT_PROBE" ] && { echo "1 failed"; exit 1; }; exit 0`,
		);
		const r = probe();
		expect(!r.ok && r.clause).toMatch(/prints no `FAIL <path>`/);
	});

	it("fails a command that ignores its argument and runs other files", () => {
		command(
			`[ -n "$WFC_VERDICT_PROBE" ] && { echo " FAIL  $1"; echo " FAIL  tests/other.test.ts"; exit 1; }; exit 0`,
		);
		const r = probe();
		expect(!r.ok && r.clause).toMatch(
			/does not run the files it is given alone/,
		);
	});

	it("fails a command red without the variable", () => {
		command(`echo " FAIL  $1"; exit 1`);
		const r = probe();
		expect(!r.ok && r.clause).toMatch(/without WFC_VERDICT_PROBE/);
	});
});

describe("the proof record", () => {
	it("reads none where no canary is declared, and says so", () => {
		const s = proofState({ root, command: COMMAND, canary: null, markers });
		expect(s).toEqual({ state: "none" });
		expect(buildStaysLine(s)).toMatch(/no canary declared/);
	});

	it("probes once, then reads fresh until the canary changes", () => {
		command(CONFORMING);
		const at = { root, command: COMMAND, canary: CANARY, markers };
		expect(proofState(at)).toEqual({ state: "stale" });
		expect(ensureProof(at)).toEqual({ state: "fresh" });
		expect(proofState(at)).toEqual({ state: "fresh" });
		fs.appendFileSync(path.join(root, CANARY), "edited\n");
		expect(proofState(at)).toEqual({ state: "stale" });
	});

	it("reads stale once the command text changes", () => {
		command(CONFORMING);
		ensureProof({ root, command: COMMAND, canary: CANARY, markers });
		expect(
			proofState({ root, command: `${COMMAND} --x`, canary: CANARY, markers }),
		).toEqual({ state: "stale" });
	});

	it.each(["npm test --", "npm run --silent test"])(
		"reads stale once the npm script %s runs changes (#6053)",
		(npm) => {
			const pkg = (script: string) =>
				fs.writeFileSync(
					path.join(root, "package.json"),
					JSON.stringify({ scripts: { test: script } }),
				);
			pkg(COMMAND);
			const at = { root, command: npm, canary: CANARY, markers };
			const run = (_line: string, { env }: { env: NodeJS.ProcessEnv }) =>
				env.WFC_VERDICT_PROBE
					? { code: 1, out: ` FAIL  ${CANARY}` }
					: { code: 0, out: "" };
			expect(ensureProof({ ...at, run })).toEqual({ state: "fresh" });
			pkg(`${COMMAND} --other`);
			expect(proofState(at)).toEqual({ state: "stale" });
		},
	);

	function nodeRunner(exitOnRed: number, tree = root) {
		fs.mkdirSync(path.join(tree, "tests"), { recursive: true });
		fs.copyFileSync(path.join(root, CANARY), path.join(tree, CANARY));
		fs.writeFileSync(
			path.join(tree, "runner.js"),
			`process.exit(require("./decide.js")(process.argv[2]));\n`,
		);
		fs.writeFileSync(
			path.join(tree, "decide.js"),
			`module.exports = (f) => { if (!process.env.WFC_VERDICT_PROBE) return 0; console.log(" FAIL  " + f); return ${exitOnRed}; };\n`,
		);
		return { root: tree, command: "node runner.js", canary: CANARY, markers };
	}

	it("reprobes once a runner whose path holds an escaped blank changes (#6679); paired with 'reprobes a passed record once a module the runner requires changes (#5327)'", () => {
		const at = nodeRunner(1);
		fs.renameSync(
			path.join(root, "runner.js"),
			path.join(root, "my runner.js"),
		);
		const spaced = { ...at, command: "node my\\ runner.js" };
		expect(ensureProof(spaced)).toEqual({ state: "fresh" });
		fs.appendFileSync(path.join(root, "my runner.js"), "// changed\n");
		expect(proofState(spaced)).toEqual({ state: "stale" });
	});

	it.each([
		["a `-c` string", `sh -c 'node runner.js "$0"'`, "runner.js"],
		["a redirect", "node runner.js < input.txt", "input.txt"],
	])(
		"reprobes once a file named in %s changes (#6679); paired with 'reprobes a passed record once a module the runner requires changes (#5327)'",
		(_, line, changed) => {
			const at = { ...nodeRunner(1), command: line };
			fs.writeFileSync(path.join(root, "input.txt"), "");
			expect(ensureProof(at)).toEqual({ state: "fresh" });
			fs.appendFileSync(path.join(root, changed), "// changed\n");
			expect(proofState(at)).toEqual({ state: "stale" });
		},
	);

	it("reprobes a failed record once a module the runner requires is fixed (#5327)", () => {
		const at = nodeRunner(0);
		expect(ensureProof(at).state).toBe("failed");
		nodeRunner(1);
		expect(proofState(at)).toEqual({ state: "stale" });
		expect(ensureProof(at)).toEqual({ state: "fresh" });
	});

	it("reprobes a passed record once a module the runner requires changes (#5327)", () => {
		const at = nodeRunner(1);
		expect(ensureProof(at)).toEqual({ state: "fresh" });
		nodeRunner(0);
		expect(proofState(at)).toEqual({ state: "stale" });
		expect(ensureProof(at).state).toBe("failed");
	});

	it("keeps each runner's verdict beside the others (#5327)", () => {
		const at = nodeRunner(1);
		ensureProof(at);
		nodeRunner(0);
		ensureProof(at);
		nodeRunner(1);
		expect(proofState(at)).toEqual({ state: "fresh" });
	});

	it("reprobes a passed record once a file the runner's config names changes (#5327)", () => {
		const at = nodeRunner(1);
		fs.writeFileSync(
			path.join(root, "vitest.config.ts"),
			`export default { test: { reporters: ["./reporter.ts"] } };\n`,
		);
		fs.writeFileSync(path.join(root, "reporter.ts"), "export default {};\n");
		expect(ensureProof(at)).toEqual({ state: "fresh" });
		fs.appendFileSync(path.join(root, "reporter.ts"), "// prints no FAIL\n");
		expect(proofState(at)).toEqual({ state: "stale" });
	});

	it("shares a proof between worktrees whose runner bytes match, and refuses it where a runner file differs (#6252)", () => {
		expect(ensureProof(nodeRunner(1))).toEqual({ state: "fresh" });
		const second = fs.mkdtempSync(path.join(os.tmpdir(), "verdict-probe-"));
		try {
			const there = nodeRunner(1, second);
			expect(proofState(there)).toEqual({ state: "fresh" });
			fs.appendFileSync(path.join(second, "decide.js"), "// differs\n");
			expect(proofState(there)).toEqual({ state: "stale" });
		} finally {
			fs.rmSync(second, { recursive: true, force: true });
		}
	});

	it("reprobes a passed record once a module the runner loads from outside its checkout changes (#6252)", () => {
		const outside = path.join(
			path.dirname(root),
			`${path.basename(root)}-x.js`,
		);
		try {
			fs.writeFileSync(outside, "// v1\n");
			fs.writeFileSync(
				path.join(root, "loads-outside.js"),
				`require("../${path.basename(outside)}");\n`,
			);
			const at = {
				root,
				command: "node loads-outside.js",
				canary: CANARY,
				markers,
			};
			const run = (_line: string, { env }: { env: NodeJS.ProcessEnv }) =>
				env.WFC_VERDICT_PROBE
					? { code: 1, out: ` FAIL  ${CANARY}` }
					: { code: 0, out: "" };
			expect(ensureProof({ ...at, run })).toEqual({ state: "fresh" });
			fs.writeFileSync(outside, "// v2\n");
			expect(proofState(at)).toEqual({ state: "stale" });
		} finally {
			fs.rmSync(outside, { force: true });
		}
	});

	it("keys a runner the command reaches in the core, where the working copy lacks it (#5327)", () => {
		const core = fs.mkdtempSync(path.join(os.tmpdir(), "verdict-core-"));
		vi.stubEnv("WFC_SCRIPT_ROOT", core);
		try {
			fs.writeFileSync(path.join(core, "core-runner.js"), "// v1\n");
			const at = {
				root,
				command: "node core-runner.js",
				canary: CANARY,
				markers,
			};
			const run = (_line: string, { env }: { env: NodeJS.ProcessEnv }) =>
				env.WFC_VERDICT_PROBE
					? { code: 1, out: ` FAIL  ${CANARY}` }
					: { code: 0, out: "" };
			expect(ensureProof({ ...at, run })).toEqual({ state: "fresh" });
			fs.writeFileSync(path.join(core, "core-runner.js"), "// v2\n");
			expect(proofState(at)).toEqual({ state: "stale" });
		} finally {
			vi.unstubAllEnvs();
			fs.rmSync(core, { recursive: true, force: true });
		}
	});

	it("names a walk gap once where two runner starts reach it (#6016)", () => {
		fs.writeFileSync(
			path.join(root, "gap.js"),
			`require(require("node:path").join(process.argv[2], "x.js"));\n`,
		);
		for (const start of ["one.js", "two.js"])
			fs.writeFileSync(path.join(root, start), `require("./gap.js");\n`);
		const said: string[] = [];
		const run = (_line: string, { env }: { env: NodeJS.ProcessEnv }) =>
			env.WFC_VERDICT_PROBE
				? { code: 1, out: ` FAIL  ${CANARY}` }
				: { code: 0, out: "" };
		ensureProof({
			root,
			command: "node one.js && node two.js",
			canary: CANARY,
			markers,
			run,
			say: (l) => said.push(l),
		});
		expect(said.filter((l) => l.includes("gap.js"))).toEqual([
			expect.stringMatching(/gap\.js holds a load the walk cannot read/),
		]);
	});

	it("reads an unreadable record as stale, never fresh", () => {
		fs.writeFileSync(path.join(markers, "verdict-proof.json"), "{not json");
		expect(
			proofState({ root, command: COMMAND, canary: CANARY, markers }),
		).toEqual({ state: "stale" });
	});

	it("records a failed probe with its clause, and keeps it until the command changes", () => {
		command("exit 0");
		const at = { root, command: COMMAND, canary: CANARY, markers };
		const s = ensureProof(at);
		expect(s.state).toBe("failed");
		expect(proofState(at)).toEqual(s);
		expect(buildStaysLine(s)).toMatch(/the verdict probe failed: it exits 0/);
		expect(buildStaysLine(s)).toMatch(/code-standards-base\.md/);
	});

	it("the lander's backstop marks every passed verdict failed", () => {
		command(CONFORMING);
		const at = { root, command: COMMAND, canary: CANARY, markers };
		ensureProof(at);
		expect(voidProof("npm test exited 1", markers)).toBe(true);
		const s = proofState(at);
		expect(s.state).toBe("failed");
		expect(s.state === "failed" && s.clause).toMatch(/naming no failing file/);
		expect(voidProof("again", markers)).toBe(false);
	});
});

describe("a run that never reached a verdict (#5983)", () => {
	const buildAt = () => ({ root, command: COMMAND, canary: CANARY, markers });
	const healthy = (_line: string, { env }: { env: NodeJS.ProcessEnv }) =>
		env.WFC_VERDICT_PROBE
			? { code: 1, out: ` FAIL  ${CANARY}\n` }
			: { code: 0, out: "" };
	const loadRefused = {
		code: SUITE_NOT_RUN_EXIT,
		out: "run-vitest: REFUSED — load1 31.2 is at or above the 24 ceiling (#830), and WFC_LOAD_NO_HOLD=1 asks for no load hold (#6038).\n",
	};

	function settles(first: Parameters<typeof ensureProof>[0]["run"]) {
		const said: string[] = [];
		expect(
			ensureProof({ ...buildAt(), run: first, say: (l) => said.push(l) }),
		).toEqual({ state: "stale" });
		expect(said.join("\n")).toMatch(/inconclusive, nothing recorded/);
		expect(proofState(buildAt())).toEqual({ state: "stale" });
		const run = vi.fn(healthy);
		expect(ensureProof({ ...buildAt(), run })).toEqual({ state: "fresh" });
		expect(run).toHaveBeenCalledTimes(2);
	}

	it("records nothing for a load-refused red, so a healthy run next proves it", () => {
		settles(() => loadRefused);
	});

	it("records nothing for a red killed or timed out to a null status", () => {
		settles(() => ({ code: null, out: "spawnSync sh ETIMEDOUT" }));
	});

	it.each([
		["refused", loadRefused],
		["killed", { code: null, out: "" }],
	])("records nothing for a %s green", (_kind, green) => {
		settles((line, opts) =>
			opts.env.WFC_VERDICT_PROBE ? healthy(line, opts) : green,
		);
	});

	it.each([undefined, "1"])(
		"gives both canary runs its caller's load hold setting, %s (#8612)",
		(noHold) => {
			const run = vi.fn(healthy);
			ensureProof({ ...buildAt(), run, env: { WFC_LOAD_NO_HOLD: noHold } });
			expect(run).toHaveBeenCalledTimes(2);
			for (const [, opts] of run.mock.calls)
				expect(opts.env.WFC_LOAD_NO_HOLD).toBe(noHold);
		},
	);

	it("names the runner's load refusal in its inconclusive line (#6038)", () => {
		const said: string[] = [];
		ensureProof({
			...buildAt(),
			run: () => loadRefused,
			say: (l) => said.push(l),
		});
		expect(said.join("\n")).toMatch(
			/inconclusive, nothing recorded — the red run exited 75, refused before the suite ran: run-vitest: REFUSED — load1 31\.2 is at or above the 24 ceiling \(#830\), and WFC_LOAD_NO_HOLD=1 asks for no load hold \(#6038\); the next commit/,
		);
	});

	it("records nothing for a real shell run ended on a signal", () => {
		command("kill -9 $$");
		expect(ensureProof(buildAt())).toEqual({ state: "stale" });
		command(CONFORMING);
		expect(ensureProof(buildAt())).toEqual({ state: "fresh" });
	});

	it("still records a fail where the suite ran and named no failing file", () => {
		command(
			`[ -n "$WFC_VERDICT_PROBE" ] && { echo "1 failed"; exit 1; }; exit 0`,
		);
		expect(ensureProof(buildAt()).state).toBe("failed");
		expect(proofState(buildAt())).toMatchObject({
			state: "failed",
			clause: expect.stringMatching(
				/prints no `FAIL <path>`.*naming the canary/,
			),
		});
	});

	it("records nothing where the green fails too, unlike the fail where the suite ran and named no failing file (#5991)", () => {
		settles(() => ({ code: 1, out: "MISSING plugin/node_modules — npm ci\n" }));
	});

	it("still records a fail, running no green, where the red names another file", () => {
		const run = vi.fn(() => ({ code: 1, out: " FAIL  tests/other.test.ts\n" }));
		expect(ensureProof({ ...buildAt(), run }).state).toBe("failed");
		expect(run).toHaveBeenCalledTimes(1);
	});
});
