// @vitest-environment node

import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	expectMidCommand,
	KILLED_LIFETIME_S,
	parseFirstLine,
	pastStale,
	readKillLines,
	readPolls,
	republished,
	root,
	run,
	runFile,
	SCRIPT,
	spawnDetached,
	untilPublished,
	untilVerdict,
	WIDE_MISSING,
} from "./lib/bg-run-testkit.ts";
import { ignoreFailure } from "./lib/caught.js";
import { commandPath } from "./lib/command-path-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("a relaunch whose old directory is written mid-delete (#1355)", () => {
	it("still publishes and runs when the old run's watcher writes into it", () => {
		expect(run(["run", "relaunched", "true"]).status).toBe(0);
		const bin = join(root, "bin");
		mkdirSync(bin);
		const realRm = commandPath("rm");
		writeFileSync(
			join(bin, "rm"),
			`#!/usr/bin/env bash
marked=()
for a in "$@"; do [ -f "$a/token" ] && marked+=("$a"); done
${shellQuote(realRm)} "$@"
for a in "\${marked[@]}"; do mkdir -p "$a/.kill-recorded"; done
[ "\${#marked[@]}" -eq 0 ]
`,
			{ mode: 0o755 },
		);

		const got = run(["run", "relaunched", "true"], {
			PATH: `${bin}:${process.env.PATH}`,
		});
		expect(got.stderr).not.toContain("cannot publish");
		expect(got.status).toBe(0);
		expect(readFileSync(join(root, "relaunched", "status"), "utf8")).toBe(
			"exit=0\n",
		);
		expect(existsSync(join(root, "relaunched", ".kill-recorded"))).toBe(false);
	});
});

describe("a check overlapping a same-name re-run (#3097)", () => {
	const gate = () => join(root, "gate");
	const openGate = (point: string) => writeFileSync(`${gate()}.${point}`, "");
	const atGate = (point: string) =>
		waitUntil(`the check to hold at ${point}`, () =>
			existsSync(`${gate()}.${point}.waiting`),
		);

	function gatedCheck(name: string, extra: Record<string, string> = {}) {
		const child = spawn(SCRIPT, ["check", name], {
			env: buildEnv({ WFC_BG_CHECK_GATE: gate(), ...WIDE_MISSING, ...extra }),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const exited = new Promise<{
			status: number | null;
			stdout: string;
			stderr: string;
		}>((done) =>
			child.on("exit", (status) => done({ status, stdout, stderr })),
		);
		return { child, exited };
	}

	const toGrave = (name: string, n: number) =>
		renameSync(join(root, name), join(root, `.grave-${name}-${n}`));

	it("answers for the re-run, recording no kill, when the old directory goes to its grave mid-read", async () => {
		expect(
			run(["run", "regraved", "sh", "-c", "echo first-output; exit 7"]).status,
		).toBe(7);
		openGate("record");
		const { child, exited } = gatedCheck("regraved");
		try {
			await atGate("1");
			toGrave("regraved", 1);
			openGate("1");
			await waitUntil("the check to look again", () => readPolls().missing > 0);
			expect(
				run(["run", "regraved", "sh", "-c", "echo second-output"]).status,
			).toBe(0);
			// #5665
			await atGate("2");
			openGate("2");

			const got = await exited;
			expect(got.status).toBe(0);
			expect(parseFirstLine(got.stdout)).toBe("DONE exit=0");
			expect(got.stdout).toContain("second-output");
			expect(got.stdout).not.toContain("first-output");
			expect(readKillLines().filter((l) => l.name === "regraved")).toHaveLength(
				0,
			);
		} finally {
			child.kill("SIGKILL");
		}
	});

	it("says it raced, UNKNOWN and recording no kill, when the run is replaced on both tries", async () => {
		expect(run(["run", "twice", "true"]).status).toBe(0);
		openGate("record");
		const { child, exited } = gatedCheck("twice");
		try {
			await atGate("1");
			toGrave("twice", 1);
			openGate("1");
			await waitUntil("the check to look again", () => readPolls().missing > 0);
			expect(run(["run", "twice", "true"]).status).toBe(0);
			await atGate("2");
			toGrave("twice", 2);
			openGate("2");

			const got = await exited;
			expect(got.status).toBe(3);
			expect(got.stderr).toContain(
				"run twice was replaced twice while check read it",
			);
			expect(readKillLines().filter((l) => l.name === "twice")).toHaveLength(0);
		} finally {
			child.kill("SIGKILL");
		}
	});

	it("puts no kill record in a re-run that publishes between the read and the record", async () => {
		const { pid: firstPid } = spawnDetached(
			["run", "rerecorded", "sleep", KILLED_LIFETIME_S],
			buildEnv(),
		);
		let secondPid: number | undefined;
		let child: ReturnType<typeof gatedCheck>["child"] | undefined;
		try {
			await untilPublished("rerecorded");
			const firstToken = runFile("rerecorded", "token");
			expectMidCommand("rerecorded", firstPid);
			process.kill(-firstPid, "SIGKILL");
			expect(
				parseFirstLine((await untilVerdict("rerecorded")).stdout),
			).toContain("KILLED");
			openGate("1");
			openGate("2");
			const gated = gatedCheck("rerecorded", pastStale());
			child = gated.child;
			await atGate("record");

			secondPid = spawnDetached(
				["run", "rerecorded", "sleep", KILLED_LIFETIME_S],
				buildEnv(),
			).pid;
			await waitUntil(
				"the re-run to publish",
				republished("rerecorded", firstToken),
			);
			openGate("record");

			const got = await gated.exited;
			expect(got.status).toBe(1);
			expect(parseFirstLine(got.stdout)).toContain("KILLED");
			expect(existsSync(join(root, "rerecorded", ".kill-recorded"))).toBe(
				false,
			);
		} finally {
			child?.kill("SIGKILL");
			for (const pid of [firstPid, secondPid])
				if (pid !== undefined)
					ignoreFailure(() => process.kill(-pid, "SIGKILL"));
		}
	});
});
