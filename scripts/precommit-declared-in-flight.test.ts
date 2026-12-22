// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	declared,
	fixture,
	GATES,
	run,
	temps,
} from "./lib/precommit-declared-testkit.ts";

describe("the test gate beside the committing session's own in-flight touched run (#5716)", () => {
	const Own = "sess-in-flight";
	const scratch = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "in-flight-tmp-"));
		temps.push(dir);
		return dir;
	};
	const queued = (session: string, args: string[]) => {
		const tmp = scratch();
		const queueDir = path.join(tmp, "wfc-suite-queue");
		fs.mkdirSync(queueDir);
		fs.writeFileSync(
			path.join(queueDir, `run-${process.pid}.json`),
			JSON.stringify({
				pid: process.pid,
				at: Date.parse("2026-11-24T10:00:00.000Z"),
				session,
				args,
			}),
		);
		return tmp;
	};
	const Touched: string[] = [];
	const gateRun = (extra: NodeJS.ProcessEnv) => {
		const root = fixture({ commands: { test: declared.test } });
		return run(root, GATES.test, undefined, extra);
	};

	it("refuses the commit, naming the run and saying to commit again once it ends, and runs nothing", () => {
		const { code, out, ran } = gateRun({
			CLAUDE_CODE_SESSION_ID: Own,
			TMPDIR: queued(Own, Touched),
		});
		expect(code).toBe(3);
		expect(ran("test")).toBe(false);
		expect(out).toMatch(
			new RegExp(
				`pre-commit: this session's own touched test run is still in flight — PID ${process.pid}, started 2026-11-24T10:00:00\\.000Z, \`NODE_OPTIONS=--max-old-space-size=2048 node \\S*run-vitest\\.js\` — so this commit is refused before '`,
			),
		);
		expect(out).toContain(
			`\` — so this commit is refused before '${declared.test}' runs beside it (#5716).\n  Commit again once that run ends: its notification brings its verdict.\n`,
		);
	});

	it.each([
		[
			"another session's run",
			{ CLAUDE_CODE_SESSION_ID: Own },
			"sess-other",
			Touched,
		],
		["no session id", {}, Own, Touched],
		[
			"a named run of its own",
			{ CLAUDE_CODE_SESSION_ID: Own },
			Own,
			[...Touched, "a.test.ts"],
		],
	])("runs as today beside %s", (_name, env, session, argv) => {
		const { code, out, ran } = gateRun({
			...env,
			TMPDIR: queued(session, argv),
		});
		expect(out).not.toContain("in flight");
		expect(code).toBe(0);
		expect(ran("test")).toBe(true);
	});

	it("runs as today where the queue will not read, saying it could not check", () => {
		const tmp = scratch();
		fs.writeFileSync(path.join(tmp, "wfc-suite-queue"), "not a directory");
		const { code, out, ran } = gateRun({
			CLAUDE_CODE_SESSION_ID: Own,
			TMPDIR: tmp,
		});
		expect(out).toContain(
			"pre-commit: this session's test-run records would not read, so the commit goes ahead without checking for an in-flight touched run (#5716).\n",
		);
		expect(code).toBe(0);
		expect(ran("test")).toBe(true);
	});

	it.each(["batch", "tested"])(
		"leaves the lander's %s path untouched",
		(gates) => {
			const { code, out, ran } = gateRun({
				CLAUDE_CODE_SESSION_ID: Own,
				TMPDIR: queued(Own, Touched),
				wfc_gates: gates,
			});
			expect(out).not.toContain("in flight");
			expect(code).toBe(0);
			expect(ran("test")).toBe(false);
		},
	);
});
