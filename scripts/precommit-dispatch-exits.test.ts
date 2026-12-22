// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ALL,
	fixture,
	hook,
	hookCall,
	left,
	SCRIPT,
	temps,
} from "./lib/precommit-dispatch-testkit.ts";
import { STOPPED_LINE } from "./lib/precommit-gate-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";
import { isDead } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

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

describe("the hook's dispatcher line", () => {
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
});
