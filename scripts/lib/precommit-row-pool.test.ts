// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture, SCRIPT } from "./precommit-dispatch-testkit.ts";
import { ROOT } from "./precommit-gate-testkit.ts";
import { END_GRACE_MS, openRowPool } from "./precommit-row-pool.mts";

const ROW = { id: "plugin-hooks" };
const node = process.execPath;
const was = process.cwd();
afterEach(() => {
	process.execPath = node;
	process.chdir(was);
	vi.unstubAllEnvs();
});

function stub(act: string) {
	const { root, core } = fixture(SCRIPT);
	process.chdir(root);
	vi.stubEnv("WFC_PLUGIN_ROOT", ROOT);
	vi.stubEnv("WFC_SCRIPT_ROOT", core);
	vi.stubEnv("CLAUDE_PROJECT_DIR", root);
	vi.stubEnv("STUB_LOG", `${root}/load.log`);
	vi.stubEnv("STUB_ACT", act);
}

describe("one row's process", () => {
	it("is ended, and its row refused, past the time limit (#8309), and passes within it", async () => {
		stub("generate-plugin-hooks:stuck");
		const short = openRowPool({ limitMs: 1500 });
		expect((await short.run(ROW)).verdict).toEqual({
			fault: "it gave no verdict in 1.5 s, so its process was ended",
		});
		short.end();

		vi.stubEnv("STUB_ACT", "");
		const usual = openRowPool();
		expect((await usual.run(ROW)).verdict).toMatchObject({ exit: 0 });
		usual.end();
	});

	it("ends at once where it is idle (#8309), and leaves no process", async () => {
		stub("");
		const pool = openRowPool();
		await pool.run(ROW);
		const began = performance.now();
		pool.end();
		expect(performance.now() - began).toBeLessThan(END_GRACE_MS);
	});

	it("refuses its row where it will not start (#8309)", async () => {
		stub("");
		process.execPath = "/nonexistent/node";
		const pool = openRowPool();
		expect((await pool.run(ROW)).verdict).toEqual({
			fault: expect.stringContaining("its process did not start"),
		});
		expect(pool.inHand()).toEqual([]);
	});
});
