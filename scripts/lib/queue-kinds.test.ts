// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { hostRoot } from "./host-root.js";
import { chargeMb as launchChargeMb } from "./launch-charge.js";
import { drawingPhrase, QUEUE_KINDS, queueDirOf } from "./queue-kinds.mts";
import { readLiveQueued, readTestsHeldOnMemory } from "./suite-queue.js";

type QueueKindId = keyof typeof QUEUE_KINDS;

const IDS = Object.keys(QUEUE_KINDS) as QueueKindId[];
const FALLBACK_MB: Record<QueueKindId, number> = {
	suite: launchChargeMb({ kind: "suite" }),
	tsc: launchChargeMb({ kind: "tsc", root: hostRoot() }),
	browser: launchChargeMb({ kind: "browser" }),
	large: 3584,
};
const dirs: string[] = [];

const scratchTemp = () => {
	const dir = mkScratchDir("queue-kinds-");
	dirs.push(dir);
	vi.stubEnv("TMPDIR", dir);
	return dir;
};

afterEach(() => {
	vi.unstubAllEnvs();
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe("the admitting queue kinds (#8756)", () => {
	it.each([
		["suite", "suites, type-checks, browser checks and large jobs"],
		["tsc", "suites, browser checks and large jobs"],
		["browser", "suites, type-checks, browser checks and large jobs"],
		["large", "suites, type-checks and browser checks"],
	] as const)("names what a %s wait's climb counts", (id, phrase) => {
		expect(drawingPhrase(id)).toBe(phrase);
	});

	it.each(IDS)("charges a %s launch held on memory", (id) => {
		scratchTemp();
		const dir = queueDirOf(id);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, `wfc-suite-queue-${process.pid}.json`),
			JSON.stringify({ pid: process.pid, at: 1, memoryHeld: true }),
		);
		expect(readTestsHeldOnMemory()).toEqual([
			{ pid: process.pid, chargeMb: FALLBACK_MB[id] },
		]);
	});

	it("reads a reserve for every kind that states one, and says why where its queue will not read", () => {
		scratchTemp();
		for (const id of IDS) fs.writeFileSync(queueDirOf(id), "");
		expect(readLiveQueued()).toEqual(
			Object.fromEntries(
				(
					[
						["browser", "browser-check"],
						["large", "large-job"],
					] as const
				).map(([id, noun]) => [
					id,
					{
						pids: [],
						live: [],
						unread: {
							why: expect.stringMatching(
								new RegExp(`${noun} queue .* would not read \\(ENOTDIR`),
							),
							chargeMb: FALLBACK_MB[id],
						},
					},
				]),
			),
		);
	});
});
