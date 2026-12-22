// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	KEY_VAR,
	overflowFixture,
} from "./lib/dispatch-sessions-overflow-testkit.ts";
import { ROUTING } from "./lib/dispatch-sessions-testkit.ts";

const { fx, label, overflowEnv, stub } = overflowFixture();
const { buildBaseEnv, readArgvLines } = fx;

describe("an overflow seat (#2610)", () => {
	it("launches an opus member by the standard row with burn mode on, the burn row never reaching it", async () => {
		stub();
		fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");
		const r = await fx.runCoreUnder(["--dry-run", "opus", "/implement 341"], {
			cwd: process.cwd(),
			env: buildBaseEnv({ ...overflowEnv(200), ...ROUTING }),
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("headless-sessions.js launch");
		expect(r.stderr).not.toContain("burn mode");
		expect(`${r.stdout}${r.stderr}`).not.toContain("test-sonnet");
	});

	it("admits a member the standard row moves onto the overflow alias, with burn mode on", async () => {
		stub();
		fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");
		const r = await fx.runCoreUnder(["--dry-run", "sonnet", "/implement 341"], {
			cwd: process.cwd(),
			env: buildBaseEnv({ ...overflowEnv(200), ...ROUTING }),
		});
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("model table: sonnet -> test-opus-2[1m]");
		expect(r.stderr).not.toContain("burn mode");
	});

	it.each([
		"opus",
		"test-opus-2",
		"test-opus-2[1m]",
		"opus[1m]",
		"test-opus-1",
		"opusish",
	])(
		"admits %s, a spelling the table launches on the overflow alias's current model",
		async (spelling) => {
			stub();
			const r = await fx.runCoreUnder(
				["--dry-run", spelling, "/implement 341"],
				{
					cwd: process.cwd(),
					env: buildBaseEnv({ ...overflowEnv(200), ...ROUTING }),
				},
			);
			expect(r.code, r.stderr).toBe(0);
		},
	);

	it.each(["haiku", "test-fable-1"])(
		"refuses %s before the duplicate and budget gates, exit 1",
		async (spelling) => {
			stub();
			const r = await fx.runCoreUnder([spelling, "/implement 341"], {
				cwd: fx.dir,
				env: buildBaseEnv({ ...overflowEnv(200), ...ROUTING }),
			});
			expect(r.code).toBe(1);
			expect(r.stderr).toContain(
				`REFUSED: ${label()} is an overflow seat, which launches Opus alone (#1920); ${spelling} is not.`,
			);
			expect(readArgvLines()).toEqual([]);
		},
	);
});

describe("an overflow line naming a dir with no plan line (#3701)", () => {
	it("refuses the dispatch, naming the line", async () => {
		stub();
		const env = overflowEnv(200);
		const file = path.join(fx.dir, ".claude", "refill-seats");
		fs.writeFileSync(
			file,
			`~/.claude3\n~/.claude2 api key=${KEY_VAR} grant=200 cycle-day=20\n`,
		);
		const r = await fx.runCoreUnder(["--dry-run", "opus", "/implement 341"], {
			cwd: process.cwd(),
			env: buildBaseEnv(env),
		});
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(`${file}:2: ~/.claude2 has no plan seat line`);
		expect(readArgvLines()).toEqual([]);
	});
});
