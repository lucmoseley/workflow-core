// @vitest-environment node

import { appendFileSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CHUNK,
	EXIT,
	grow,
	INTERVAL_S,
	paths,
	toolCall,
	toolResult,
	turnEnd,
	watch,
	watchLog,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("reading the agent's own log (#5421)", () => {
	beforeEach(() => writeFileSync(paths.artefact, CHUNK));

	it("ends DONE between checks, before any check or the ceiling, naming the size then (#5496)", async () => {
		writeFileSync(paths.log, toolCall);
		const r = await watch(
			[paths.artefact, "8", "4", "--log", paths.log],
			[
				[1, grow(paths.artefact)],
				[2, () => appendFileSync(paths.log, toolResult + turnEnd)],
			],
		);
		expect(r.status).toBe(EXIT.DONE);
		expect(r.stdout).toMatch(new RegExp(`^DONE ${paths.artefact} size=20 `));
	}, 15_000);

	it("falls back to growth alone on a malformed log, saying so once", async () => {
		writeFileSync(paths.log, "not json\n");
		const r = await watchLog();
		expect(r.status).toBe(EXIT.STALLED);
		expect(r.stderr.match(/judging on growth alone/g)).toEqual([
			"judging on growth alone",
		]);
		expect(r.stderr).toContain(`${paths.log} holds no turn record`);
	}, 15_000);

	it("says on its start line when no log is read", async () => {
		const r = await watch([paths.artefact, String(INTERVAL_S)]);
		expect(r.stderr).toContain("on growth alone, no agent log");
	}, 15_000);
});
