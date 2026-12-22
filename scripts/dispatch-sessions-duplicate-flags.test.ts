// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, runCore, ledger } = fx;

describe("the duplicate gate (mantahostels#1337)", () => {
	it("honours --force, which is the way back in (pair: refuses a second launch of an issue it already launched)", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		expect((await runCore(["--force", "sonnet", "/implement 341"])).code).toBe(
			0,
		);
	});

	it("reports under --dry-run but does not refuse — a preview must not hide it", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const preview = await runCore(["--dry-run", "sonnet", "/implement 341"]);
		expect(preview.code).toBe(0);
		expect(preview.stderr).toContain("a real run would have exited 4");
		expect(preview.stdout).toContain("would launch");
	});

	it("writes no ledger entry for a --dry-run", async () => {
		stubClaude({});
		await runCore(["--dry-run", "sonnet", "/implement 341"]);
		expect(fs.existsSync(ledger())).toBe(false);
	});
});
