// @vitest-environment node

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	KILLED_LIFETIME_S,
	parseFirstLine,
	readPolls,
	root,
	run,
	runWithout,
	SCRIPT,
	spawnDetached,
	TIGHT_MISSING,
} from "./lib/bg-run-testkit.ts";
import { ignoreFailure } from "./lib/caught.js";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { WAIT_CEILING_MS, waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

const DEFAULT_MISSING_POLLS = Math.round(2 / 0.1);

const publishGate = () => join(root, "publish-gate");

const spawnHeld = (name: string, command: string[]) =>
	spawnDetached(
		["run", name, ...command],
		buildEnv({
			WFC_BG_WATCH_FORK_GATE: publishGate(),
			WFC_BG_WATCH_READY_S: String(WAIT_CEILING_MS / 1000),
		}),
	);

async function readThenPublish(args: string[], env: NodeJS.ProcessEnv) {
	const child = spawn(SCRIPT, args, { env });
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => {
		stdout += d;
	});
	child.stderr.on("data", (d) => {
		stderr += d;
	});
	const exited = closeCodeOf(child);
	try {
		await waitUntil(
			"the reader to outlast MISSING_S on a held publish",
			() => readPolls().held > 0,
		);
		writeFileSync(publishGate(), "");
		return { status: await exited, stdout, stderr };
	} finally {
		child.kill("SIGKILL");
	}
}

describe("the run-directory creation race", () => {
	it("waits out a publish held past MISSING_S for a slow watcher, at the production defaults (#2688)", async () => {
		const { pid } = spawnHeld("held", ["sleep", KILLED_LIFETIME_S]);
		try {
			const env: NodeJS.ProcessEnv = buildEnv();
			delete env.WFC_BG_MISSING_S;
			delete env.WFC_BG_MISSING_POLL_S;
			const got = await readThenPublish(["check", "held"], env);
			expect(got.stderr).not.toContain("no run named");
			expect(got.status).toBe(2);
		} finally {
			process.kill(-pid, "SIGKILL");
		}
	});

	it("finds a held publish in the root its last launch line pins, for a checker whose root moved (#2688)", async () => {
		expect(run(["run", "moved", "true"]).status).toBe(0);
		const { pid } = spawnHeld("moved", ["sleep", KILLED_LIFETIME_S]);
		try {
			await waitUntil(
				"the re-run to move the first run aside",
				() => !existsSync(join(root, "moved", "status")),
			);
			const elsewhere = join(root, "elsewhere");
			mkdirSync(elsewhere);
			const got = await readThenPublish(
				["check", "moved"],
				buildEnv({ ...TIGHT_MISSING, WFC_BG_ROOT: elsewhere }),
			);
			expect(got.stderr).not.toContain("no run named");
			expect(got.status).toBe(2);
		} finally {
			process.kill(-pid, "SIGKILL");
		}
	});

	it("gives 'wait' the same held-publish grace (#2688)", async () => {
		const { pid } = spawnHeld("held-wait", ["sh", "-c", "exit 0"]);
		try {
			const got = await readThenPublish(
				["wait", "held-wait", "20"],
				buildEnv(TIGHT_MISSING),
			);
			expect(got.stderr).not.toContain("no run named");
			expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
		} finally {
			ignoreFailure(() => process.kill(-pid, "SIGKILL"));
		}
	});

	it("refuses a never-launched name within MISSING_S at the production defaults, the held-publish wait unspent (#2688)", () => {
		const got = runWithout(
			["WFC_BG_MISSING_S", "WFC_BG_MISSING_POLL_S"],
			["check", "never-held"],
		);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
		const { missing, held } = readPolls();
		expect(missing).toBeLessThanOrEqual(DEFAULT_MISSING_POLLS);
		expect(held).toBe(0);
	});
});
