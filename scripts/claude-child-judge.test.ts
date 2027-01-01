// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REFUSED_AUTH, writeSeatHelper } from "./lib/auth-status-fake.ts";
import {
	judge,
	judgeFixture,
	judgeLog,
	readJudged,
	shape,
	spec,
} from "./lib/claude-child-judge-testkit.ts";
import { dir, hasLaunched, run, seat } from "./lib/claude-child-testkit.ts";
import { readJudgeCalls } from "./lib/gate-judge-fake.ts";
import { JUDGE_REFUSED_EXIT, judgeArgs } from "./lib/gate-judge-mode.js";

judgeFixture();

describe("judge", () => {
	it("gives the child the judge mode's flags, the prompt on stdin, in an empty directory", () => {
		const r = judge();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("child said hello\n");
		expect(readJudged().argv).toEqual(judgeArgs(spec));
		expect(readJudged().argv).toEqual(
			expect.arrayContaining([
				"sonnet",
				"--effort",
				"medium",
				"--tools",
				"--setting-sources",
				"--strict-mcp-config",
				"--disable-slash-commands",
				"--no-session-persistence",
				"--json-schema",
			]),
		);
		expect(readJudged().stdin).toBe("What waits does this body make?\n");
		expect(readJudged().cwdEntries).toEqual([]);
		expect(readJudged().cwd).not.toBe(process.cwd());
		expect(readJudged().configDir).toBe(seat);
	});

	it("empties its working directory of what a call before it left", () => {
		judge();
		fs.writeFileSync(path.join(readJudged().cwd, "left-behind.txt"), "x\n");
		expect(judge().status).toBe(0);
		expect(readJudgeCalls(judgeLog())).toHaveLength(2);
		expect(readJudged().cwdEntries).toEqual([]);
	});

	const boundRefusal =
		"--timeout-ms is a whole number of milliseconds, 1 or more.";
	const modelRefusal =
		"--model names the judge's model, such as sonnet or opus.";
	const schemaRefusal = "--schema is the answer's JSON schema, a JSON object.";
	const bounded = ["--timeout-ms", "60000"];
	const modelled = ["--model", "sonnet"];
	it.each([
		["no bound", boundRefusal, ["judge", "--config-dir", "SEAT", ...shape]],
		[
			"a bound that is no number",
			boundRefusal,
			["judge", "--config-dir", "SEAT", "--timeout-ms", "soon", ...shape],
		],
		[
			"a bound of nothing",
			boundRefusal,
			["judge", "--config-dir", "SEAT", "--timeout-ms", "0", ...shape],
		],
		[
			"no model",
			modelRefusal,
			["judge", "--config-dir", "SEAT", ...bounded, "--schema", "{}"],
		],
		[
			"an effort that is no level",
			"--effort is one of low, medium, high, xhigh, max.",
			[
				"judge",
				"--config-dir",
				"SEAT",
				...bounded,
				...modelled,
				"--effort",
				"huge",
				"--schema",
				"{}",
			],
		],
		[
			"no schema",
			schemaRefusal,
			["judge", "--config-dir", "SEAT", ...bounded, ...modelled],
		],
		[
			"a schema that is no JSON object",
			schemaRefusal,
			[
				"judge",
				"--config-dir",
				"SEAT",
				...bounded,
				...modelled,
				"--schema",
				"[1]",
			],
		],
	])("refuses %s, launching nothing", (_, why, args) => {
		const r = run(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`claude-child: ${why}\n\nusage: node`);
		expect(hasLaunched()).toBe(false);
	});

	it("gives the child the model and schema it was handed", () => {
		const schema = { type: "object", properties: { ok: { type: "boolean" } } };
		const r = run(
			[
				"judge",
				"--config-dir",
				seat,
				...bounded,
				...modelled,
				"--schema",
				JSON.stringify(schema),
			],
			{ WFC_CLAUDE_BIN: path.join(dir, "claude-judge") },
			"Does it hold?\n",
		);
		expect(r.status).toBe(0);
		const argv = readJudged().argv;
		expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
		expect(JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? "")).toEqual(
			schema,
		);
	});

	it.each(REFUSED_AUTH)("refuses under %s, launching nothing", (name, env) => {
		const r = judge("60000", env);
		expect(r.status).toBe(JUDGE_REFUSED_EXIT);
		expect(r.stderr).toContain(`${name} is set`);
		expect(readJudgeCalls(judgeLog())).toEqual([]);
	});

	it("refuses an apiKeyHelper in the seat's settings, launching nothing", () => {
		writeSeatHelper(seat);
		const r = judge();
		expect(r.status).toBe(JUDGE_REFUSED_EXIT);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(readJudgeCalls(judgeLog())).toEqual([]);
	});

	it("refuses where its working directory cannot be made ready, launching nothing", () => {
		const notDir = path.join(dir, "not-a-dir");
		fs.writeFileSync(notDir, "x\n");
		const r = judge("60000", { TMPDIR: notDir });
		expect(r.status).toBe(JUDGE_REFUSED_EXIT);
		expect(r.stderr).toContain("could not be made ready");
		expect(readJudgeCalls(judgeLog())).toEqual([]);
	});
});
