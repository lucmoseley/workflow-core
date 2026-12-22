// @vitest-environment node
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hostPorts } from "./dispatch-sessions-host.js";
import { dispatchFixture } from "./dispatch-sessions-testkit.ts";

const fx = dispatchFixture();

const USAGE =
	"Current session: 40% used · resets 5pm\nCurrent week (all models): 20% used · resets Mon\n";

const adapters = {
	production: () => hostPorts(),
	testkit: () => fx.buildCorePorts(),
};

describe.each(Object.entries(adapters))("the %s ports", (_name, ports) => {
	const buildAt = () => ({
		env: fx.buildBaseEnv({ CLAUDE_CONFIG_DIR: path.join(fx.dir, "cfg") }),
		cwd: fx.dir,
	});

	it("answers a helper with its stdout and exit 0", async () => {
		const r = await ports().node(
			"lib/model-table.js",
			["settings", "off"],
			buildAt(),
		);
		expect(r).toMatchObject({ status: 0, stderr: "" });
		expect(JSON.parse(r.stdout)).toHaveProperty("modelSettings");
	});

	it("carries a helper's refusal as its exit code", async () => {
		const r = await ports().node("lib/model-table.js", ["bogus"], buildAt());
		expect(r.status).toBe(2);
	});

	it("hands the helper its stdin", async () => {
		const r = await ports().node(
			"allowance.js",
			[
				"--json",
				"--cap",
				"1",
				"--session-threshold",
				"90",
				"--week-threshold",
				"90",
			],
			{ ...buildAt(), stdin: USAGE },
		);
		expect(r.status, r.stderr).toBe(0);
		expect(JSON.parse(r.stdout)).toMatchObject({
			session: { percent: 40, trust: "fresh" },
		});
	});

	it("returns from a stagger of no length", async () => {
		await expect(ports().sleep("0")).resolves.toBeUndefined();
	});
});

describe("the production stagger", () => {
	it("sleeps its argument in seconds", async () => {
		vi.useFakeTimers();
		try {
			const woke = vi.fn();
			const slept = hostPorts().sleep("2").then(woke);
			await vi.advanceTimersByTimeAsync(1999);
			expect(woke).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(woke).toHaveBeenCalledOnce();
			await slept;
		} finally {
			vi.useRealTimers();
		}
	});
});
