// @vitest-environment node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { withoutGitRedirects } from "./lib/git-local-env.js";
import { armed } from "./lib/precommit-arm.js";
import { registerTempCleanup } from "./lib/precommit-gate-harness.js";
import {
	coreCall,
	type GateRow,
	HOOK,
	HOOK_BOUND_LIB,
	ROOT,
	STOPPED_LINE,
} from "./lib/precommit-gate-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";
import { isDead } from "./lib/process-fixture.ts";
import { REGENERATED_FILES } from "./lib/regenerated-files.js";
import { escapeRe } from "./lib/regex-group.mts";
import { stripNodeExt } from "./lib/test-kind.mts";
import { waitUntil } from "./lib/wait-for.ts";

const temps = registerTempCleanup();

const LINE = `${coreCall("node --max-semi-space-size=4", "scripts/precommit-dispatch.js")} "$@" || exit "$?"`;

const CHECK_LIB = JSON.stringify(path.join(ROOT, "scripts", "lib", "check.js"));
const STUB_HEAD = {
	cjs: `const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runCheck } = require(${CHECK_LIB});
const id = path.basename(__filename, ".js");
`,
	esm: `import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runCheck } from ${CHECK_LIB};
const id = path.basename(import.meta.filename, ".mts");
`,
};
const STUB_TAIL = {
	cjs: `module.exports = { SPEC, PROGRAM };
if (require.main === module) runCheck(SPEC);
`,
	esm: `export { SPEC, PROGRAM };
if (import.meta.main) runCheck(SPEC);
`,
};
const STUB_BODY = `const act = (process.env.STUB_ACT ?? "").split(",").find((a) => a.startsWith(id + ":"))?.split(":")[1];
if (!process.env.WFC_CHECK_SIDE) fs.appendFileSync(process.env.STUB_LOG, id + "\\n");
if (act === "throw") throw new Error(id + " will not load");
if (act === "signal") process.kill(process.pid, "SIGTERM");
const SPEC = {
	name: id,
	usage: id,
	flags: ${JSON.stringify([...new Set(GATES.flatMap((g) => g.args.filter((a) => a.startsWith("--") && a !== "--against" && a !== "--index")))])},
	against: { profile: "jsonl-reads", materialise: "tree" },
	run(ctx) {
		if (act === "broken") ctx.broken(id + " is broken");
		if (act === "fail" && fs.existsSync(path.join(ctx.value("--root") ?? ".", "red")))
			ctx.fail("STUB", id + " fault");
		return { okLine: id + " ok" };
	},
};
const PROGRAM = ({ cwd }) => {
	if (act === "hang") {
		process.kill(process.pid, "SIGTERM");
		return new Promise(() => {
			setInterval(() => {}, 1000);
			setTimeout(() => process.kill(process.pid, "SIGTERM"), 100);
		});
	}
	if (act === "scratch") {
		const scratch = path.join(cwd, "scratch-" + id);
		fs.mkdirSync(scratch);
		try {
			spawnSync("sh", [
				"-c",
				'echo "$1" > "$2"; exec sleep 30',
				"sh",
				String(process.pid),
				path.join(cwd, "ready"),
			]);
		} finally {
			fs.rmSync(scratch, { recursive: true });
		}
	}
	if (act === "broken") return { exit: 2, stdout: "", stderr: id + " is broken\\n" };
	if (act === "fail" && fs.existsSync(path.join(cwd, "red")))
		return { exit: 1, stdout: "", stderr: id + " fault\\n" };
	return { exit: 0, stdout: "", stderr: "" };
};
`;
const buildStub = (script: string) => {
	const kind = script.endsWith(".mts") ? "esm" : "cjs";
	return STUB_HEAD[kind] + STUB_BODY + STUB_TAIL[kind];
};
const gateId = (script: string) => stripNodeExt(path.basename(script));

const baseRepo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: dir,
			env: withoutGitRedirects(process.env),
		});
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
	git("add", "--", "seed.txt");
	git("commit", "-qm", "seed");
	const core = path.join(dir, ".stub-core");
	for (const g of GATES) {
		fs.mkdirSync(path.dirname(path.join(core, g.script)), { recursive: true });
		fs.writeFileSync(path.join(core, g.script), buildStub(g.script));
	}
	fs.writeFileSync(
		path.join(dir, ".git", "info", "exclude"),
		".stub-core/\nload.log\nready\nscratch-*/\n",
	);
});

function fixture(staged: Record<string, string>) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "precommit-dispatch-"));
	temps.push(root);
	baseRepo.instantiate(root);
	const core = path.join(root, ".stub-core");
	for (const [rel, body] of Object.entries(staged)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), body);
		spawnSync("git", ["add", "--", rel], { cwd: root });
	}
	return { root, core };
}

interface HookOpts {
	args?: string[];
	act?: string;
	pluginRoot?: string;
	config?: object;
	env?: Record<string, string>;
}

function hookCall(staged: Record<string, string>, opts: HookOpts) {
	const { root, core } = fixture(staged);
	if (opts.config) {
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(opts.config),
		);
	}
	const log = path.join(root, "load.log");
	const { WFC_ALWAYS_LOADED: _pool, ...inherited } = process.env;
	return {
		root,
		log,
		args: [
			"-ec",
			`${HOOK_BOUND_LIB}\n${LINE}`,
			"pre-commit",
			...(opts.args ?? ["--gates=all"]),
		],
		options: {
			cwd: root,
			env: {
				...(opts.config ? inherited : process.env),
				GITHUB_ACTIONS: "",
				WFC_PLUGIN_ROOT: opts.pluginRoot ?? ROOT,
				WFC_SCRIPT_ROOT: core,
				CLAUDE_PROJECT_DIR: root,
				STUB_ACT: opts.act ?? "",
				STUB_LOG: log,
				...opts.env,
			},
		},
	};
}

function left(root: string, log: string) {
	const scratch = fs.readdirSync(root).filter((n) => n.startsWith("scratch-"));
	const loaded = fs.existsSync(log)
		? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
		: [];
	return { loaded, scratch };
}

function hook(staged: Record<string, string>, opts: HookOpts = {}) {
	const { root, log, args, options } = hookCall(staged, opts);
	const r = spawnSync("sh", args, { ...options, encoding: "utf8" });
	return {
		code: r.status,
		out: r.stdout,
		err: r.stderr,
		...left(root, log),
	};
}

async function hookSignalled(id: string, signal: NodeJS.Signals) {
	const { root, log, args, options } = hookCall(SCRIPT, {
		act: `${id}:scratch`,
	});
	const sh = spawn("sh", args, {
		...options,
		detached: true,
		stdio: ["ignore", "ignore", "pipe"],
	});
	let err = "";
	sh.stderr.on("data", (d) => {
		err += d;
	});
	const closed = new Promise((resolve) => sh.stderr.on("close", resolve));
	const ended = new Promise<{ code: number | null; signal: string | null }>(
		(resolve) => sh.on("exit", (code, sig) => resolve({ code, signal: sig })),
	);
	const ready = path.join(root, "ready");
	const dispatcher = await waitUntil("the dispatcher to be ready", () => {
		const pid = fs.readFileSync(ready, "utf8");
		expect(pid).toMatch(/^\d+\n$/);
		return Number(pid);
	});
	process.kill(-(sh.pid ?? 0), signal);
	const shell = await ended;
	await waitUntil("the dispatcher to die", () =>
		expect(isDead(dispatcher)).toBe(true),
	);
	await closed;
	return { shell, err, ...left(root, log) };
}

const SCRIPT = { "scripts/a.js": "x\n" };
const armedBy = (p: string, sets: string[]) =>
	GATES.filter(
		(g) =>
			sets.includes(g.lander) &&
			armed(g.arm, [{ path: p, status: "A" }], [], () => true),
	).map((g) => gateId(g.script));
const ALL = armedBy("scripts/a.js", ["every", "merge", "batch", "none"]);

describe("the hook's dispatcher line", () => {
	it("is in .husky/pre-commit, once", () => {
		expect(
			HOOK.split("\n").filter((l) => l.replace(/\s+#.*$/, "") === LINE),
		).toHaveLength(1);
	});

	const callsOfRow = (row: GateRow, text: string) => {
		const call = new RegExp(
			`${escapeRe([row.script, ...row.args].join(" "))}(?![\\w./-]|\\s+[^\\s|&;<>)\\\\])`,
		);
		return text
			.split("\n")
			.filter((l) => !l.trimStart().startsWith("#") && call.test(l));
	};

	it("is the hook's only caller of a row's check", () => {
		for (const g of GATES) expect(callsOfRow(g, HOOK), g.id).toEqual([]);
	});

	it("finds a row's own call however it ends, and not another mode", () => {
		const margin = GATES.find((g) => g.id === "injector-margin");
		const skills = GATES.find(
			(g) => g.script === "scripts/check-vendored-skills.js",
		);
		if (!margin || !skills) throw new Error("a row this case reads is gone");
		const at = (tail: string) =>
			callsOfRow(
				margin,
				`node scripts/check-injector-margin.js --index${tail}`,
			);
		for (const tail of [
			' || exit "$?"',
			" && :",
			" | cat",
			" >log",
			")",
			" \\",
			"",
		])
			expect(at(tail), tail).toHaveLength(1);
		expect(at(" --json")).toEqual([]);
		expect(at("x")).toEqual([]);
		expect(
			callsOfRow(
				skills,
				`'node scripts/check-vendored-skills.js --covered "$sg_dir"' ""`,
			),
		).toEqual([]);
		expect(
			callsOfRow(margin, "# node scripts/check-injector-margin.js --index"),
		).toEqual([]);
	});

	it("exits 0 where every armed row passes, loading them in registry order, and prints one timing line per armed row only where WFC_ROW_TIMING=1", () => {
		const off = hook(SCRIPT);
		expect(off.code).toBe(0);
		expect(ALL.length).toBeGreaterThan(3);
		expect(off.loaded).toEqual(ALL);
		expect(off.err).not.toMatch(/pre-commit: timing /);
		const timing = /^pre-commit: timing (\S+) — load \d+ ms, run \d+ ms$/gm;
		const on = hook(SCRIPT, { env: { WFC_ROW_TIMING: "1" } });
		expect(on.code).toBe(0);
		expect([...on.err.matchAll(timing)].map((m) => m[1])).toEqual(
			GATES.filter((g) => ALL.includes(gateId(g.script))).map((g) => g.id),
		);
	});

	it("loads only the always rows where no path arms one", () => {
		const r = hook({ "lib/page.tsx": "x\n" });
		expect(r.code).toBe(0);
		expect(r.loaded).toEqual(
			armedBy("lib/page.tsx", ["every", "merge", "batch", "none"]),
		);
		expect(r.loaded.length).toBeGreaterThan(0);
	});

	it("arms a computed row on the pool the host config declares", () => {
		const pooled = GATES.filter(
			(g) => "computed" in g.arm && g.arm.computed === "always-loaded-pool",
		).map((g) => gateId(g.script));
		const r = hook(
			{ "STYLE.md": "x\n" },
			{ config: { alwaysLoaded: ["STYLE.md"] } },
		);
		expect(pooled.length).toBeGreaterThan(0);
		expect(r.code).toBe(0);
		expect(r.loaded).toEqual([
			...armedBy("STYLE.md", ["every", "merge", "batch", "none"]),
			...pooled,
		]);
	});

	it("passes a commit staging a test file beside a stale read-edges manifest, loading no generator of a file the lander regenerates (#6226)", () => {
		const r = hook({
			"a.test.ts": 'it("reads", () => readFileSync("docs/a.md"));\n',
			"docs/a.md": "x\n",
			"docs/test-read-edges.json": '{ "edges": {} }\n',
		});
		expect(r.code).toBe(0);
		const generators = [...REGENERATED_FILES.values()].map((f) =>
			gateId(f.generator),
		);
		expect(generators.length).toBeGreaterThan(0);
		expect(r.loaded.filter((id) => generators.includes(id))).toEqual([]);
	});

	it("arms the rule-fragments row on a source its generator scans", () => {
		const source = "docs/agents/issue-tracker.md";
		const r = hook({ [source]: "x\n" });
		expect(r.code).toBe(0);
		expect(r.loaded).toContain("generate-rule-fragments");
		expect(armedBy(source, ["every", "merge", "batch", "none"])).not.toContain(
			"generate-rule-fragments",
		);
	});

	it("exits 1 on a member's FAIL, its report on stderr, and loads nothing after", () => {
		const at = ALL.findIndex((id) =>
			GATES.some(
				(g) => g.script === `scripts/${id}.js` && g.args[0] === "--against",
			),
		);
		const red = ALL[at] ?? "";
		const r = hook({ ...SCRIPT, red: "x\n" }, { act: `${red}:fail` });
		expect(at).toBeGreaterThan(0);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${red} fault`);
		expect(r.loaded).toEqual(ALL.slice(0, at + 1));
	});

	it("spools the hook row's context, staged count and each row's ms, exit and policy, the refusing row's exit among them (#8054)", () => {
		const at = ALL.findIndex((id) =>
			GATES.some(
				(g) => g.script === `scripts/${id}.js` && g.args[0] === "--against",
			),
		);
		const red = ALL[at] ?? "";
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-spool-"));
		temps.push(dir);
		const spool = path.join(dir, "spool");

		const r = hook(
			{ ...SCRIPT, red: "x\n" },
			{ act: `${red}:fail`, env: { WFC_HOOK_SPOOL: spool } },
		);

		expect(r.code).toBe(1);
		const lines = fs
			.readFileSync(spool, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => l.split("\t"));
		expect(lines[0]?.[0]).toBe("c");
		expect(JSON.parse(lines[0]?.[1] ?? "")).toHaveProperty("dir");
		expect(lines[1]).toEqual(["f", "2"]);
		const rows = lines.filter((l) => l[0] === "r");
		const policyOf = (id: string) =>
			GATES.find((g) => g.script === `scripts/${id}.js`)?.policy;
		expect(rows.map((l) => [l[1], l[3], l[4]])).toEqual(
			ALL.slice(0, at + 1).map((id) => [
				GATES.find((g) => g.script === `scripts/${id}.js`)?.id,
				id === red ? "1" : "0",
				policyOf(id),
			]),
		);
		expect(rows.every((l) => /^\d+$/.test(l[2] ?? ""))).toBe(true);
	});

	it("exits with a program row's own code, its report on stderr", () => {
		const id =
			ALL.find((n) =>
				GATES.some(
					(g) => g.kind === "program" && g.script === `scripts/${n}.js`,
				),
			) ?? "";
		const r = hook({ ...SCRIPT, red: "x\n" }, { act: `${id}:fail` });
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${id} fault`);
		expect(r.loaded).toEqual(ALL.slice(0, ALL.indexOf(id) + 1));
	});

	it("exits 2 on a member's BROKEN", () => {
		const r = hook(SCRIPT, { act: `${ALL[1]}:broken` });
		expect(r.code).toBe(2);
		expect(r.err).toContain(`${ALL[1]} is broken`);
	});

	it("exits 2 on a member that will not load, naming its row", () => {
		const id = ALL[0] ?? "";
		const row = GATES.find((g) => g.script === `scripts/${id}.js`);
		const r = hook(SCRIPT, { act: `${id}:throw` });
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			`pre-commit: the ${row?.id} gate could not load: ${id} will not load`,
		);
	});

	it("exits 128 + n where a member signals the dispatcher, loading no row after it (#5188)", () => {
		const r = hook(SCRIPT, { act: `${ALL[0]}:signal` });
		expect(r.code).toBe(143);
		expect(r.loaded).toEqual([ALL[0]]);
		expect(r.err).toContain(STOPPED_LINE);
	});

	it("lets the row a group signal lands in clean its scratch, runs no row after, and exits 128 + n (#5188)", async () => {
		const at = ALL.findIndex((n) =>
			GATES.some((g) => g.kind === "program" && g.script === `scripts/${n}.js`),
		);
		const r = await hookSignalled(ALL[at] ?? "", "SIGINT");
		expect(at).toBeGreaterThan(-1);
		expect(r.shell.signal ?? r.shell.code).toBe(
			r.shell.signal ? "SIGINT" : 130,
		);
		expect(r.scratch).toEqual([]);
		expect(r.loaded).toEqual(ALL.slice(0, at + 1));
		expect(r.err).toContain(STOPPED_LINE);
	});

	it("exits 128 + n at once on a second signal to a row that never returns (#5188)", () => {
		const at = ALL.findIndex((n) =>
			GATES.some((g) => g.kind === "program" && g.script === `scripts/${n}.js`),
		);
		const r = hook(SCRIPT, { act: `${ALL[at]}:hang` });
		expect(r.code).toBe(143);
		expect(r.loaded).toEqual(ALL.slice(0, at + 1));
	});

	it("exits 128 + n where a signal kills git as it names the staged paths (#5188)", () => {
		const { root } = fixture({});
		const git = path.join(root, "git-signals-parent");
		fs.writeFileSync(git, "#!/bin/sh\nkill -TERM $PPID\nkill -TERM $$\n", {
			mode: 0o755,
		});
		const r = hook(SCRIPT, { env: { WFC_GIT: git } });
		expect(r.code).toBe(143);
		expect(r.loaded).toEqual([]);
		expect(r.err).toContain(STOPPED_LINE);
	});

	it.each([
		["exits non-zero", "exit 1", "could not read this commit's staged paths"],
		[
			"breaks its list off mid-entry",
			"printf 'M\\000a.txt\\000D'",
			"git's staged path list broke off mid-entry",
		],
	])(
		"refuses with exit 1, running no row, where git %s naming the staged paths",
		(_, body, says) => {
			const { root } = fixture({});
			const git = path.join(root, "git-will-not-list");
			fs.writeFileSync(git, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
			const r = hook(SCRIPT, { env: { WFC_GIT: git } });
			expect(r.code).toBe(1);
			expect(r.loaded).toEqual([]);
			expect(r.err).toContain(`pre-commit: ${says}`);
		},
	);

	it.each([
		["--gates=merge", ["every", "merge"]],
		["--gates=batch", ["every", "batch"]],
	])("passes %s through, running that lander set", (arg, sets) => {
		const r = hook(SCRIPT, { args: [arg] });
		expect(r.code).toBe(0);
		expect(r.loaded).toEqual(armedBy("scripts/a.js", sets));
	});

	it("refuses a --gates value naming no gate set with its usage, running no row (#8106)", () => {
		const r = hook(SCRIPT, { args: ["--gates=bogus"] });
		expect(r.code).toBe(2);
		expect(r.loaded).toEqual([]);
		expect(r.err).toContain("--gates names no gate set");
		expect(r.err).toContain("[--gates=commit|range|all|merge|batch|tested]");
	});

	it("refuses the commit where the dispatcher cannot start", () => {
		const empty = path.join(fixture({}).root, "no-plugin");
		fs.mkdirSync(empty);
		const r = hook(SCRIPT, { pluginRoot: empty });
		expect(r.code).not.toBe(0);
		expect(r.err).toContain("precommit-dispatch.js");
	});
});
