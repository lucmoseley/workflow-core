// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	KEY_VAR,
	overflowFixture,
} from "./lib/dispatch-sessions-overflow-testkit.ts";

const { fx, overflowEnv, stub } = overflowFixture();
const { buildBaseEnv, readArgvLines } = fx;

describe("an overflow line naming a dir with no plan line (#3701)", () => {
	it("refuses the dispatch, naming the line", async () => {
		stub();
		const env = overflowEnv(200);
		const file = path.join(fx.dir, ".claude", "refill-seats");
		fs.writeFileSync(
			file,
			`~/.claude3\n~/.claude2 api key=${KEY_VAR} grant=200 cycle-day=20\n`,
		);
		const r = await fx.runCoreUnder(["--dry-run", "/implement 341"], {
			cwd: process.cwd(),
			env: buildBaseEnv(env),
		});
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(`${file}:2: ~/.claude2 has no plan seat line`);
		expect(readArgvLines()).toEqual([]);
	});
});
