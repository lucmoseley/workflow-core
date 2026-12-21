// @vitest-environment node

import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { escapeRe } from "./lib/regex-group.mts";
import {
	CEILING_S,
	CHUNK,
	EXIT,
	INTERVAL_S,
	paths,
	toolCall,
	toolResult,
	turnEnd,
	watch,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("reading the agent's own log (#5421)", () => {
	beforeEach(() => writeFileSync(paths.artefact, CHUNK));

	describe("on the log alone, for a dispatch with no artefact", () => {
		const watchLogOnly = (steps: [at: number, act: () => void][] = []) =>
			watch(
				[
					"--no-artefact",
					String(INTERVAL_S),
					String(CEILING_S),
					"--log",
					paths.log,
				],
				steps,
			);

		it("ends DONE once the log reads stopped", async () => {
			writeFileSync(paths.log, toolCall);
			const r = await watchLogOnly([
				[1, () => appendFileSync(paths.log, toolResult + turnEnd)],
			]);
			expect(r.status).toBe(EXIT.DONE);
			expect(r.stdout).toMatch(
				new RegExp(
					`^DONE ${escapeRe(paths.log)} — the agent has stopped; read its report`,
				),
			);
		}, 15_000);

		it.each([
			["a call in flight", () => writeFileSync(paths.log, toolCall)],
			["no log yet, never MISSING", () => rmSync(paths.log, { force: true })],
		])(
			"ends CEILING on %s",
			async (_name, write) => {
				write();
				const r = await watchLogOnly();
				expect(r.status).toBe(EXIT.CEILING);
				expect(r.stdout).toMatch(
					new RegExp(`^CEILING ${escapeRe(paths.log)} — `),
				);
			},
			15_000,
		);

		it("keeps reading a malformed log to the ceiling, saying so once", async () => {
			writeFileSync(paths.log, "not json\n");
			const r = await watchLogOnly();
			expect(r.status).toBe(EXIT.CEILING);
			expect(r.stderr.match(/still reading it/g)).toEqual(["still reading it"]);
			expect(r.stderr).toContain(`${paths.log} holds no turn record`);
		}, 15_000);
	});
});
