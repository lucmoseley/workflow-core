import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const LARGE_SLOT_ENV = "WFC_LARGE_SLOT";

export const LARGE_QUEUE_NAME = "wfc-large-queue";

export const defaultLargeQueueDir = () =>
	path.join(os.tmpdir(), LARGE_QUEUE_NAME);

export function parseCapMb(text: string): number | null {
	const mb = /^[1-9][0-9]*$/.test(text) ? Number(text) : Number.NaN;
	return Number.isSafeInteger(mb) ? mb : null;
}

export function largestCapMb(totalMb: number): number {
	const { DRAW_MARGIN_MB, EARLYOOM_FLOOR_MB } = require("./suite-ladder.js");
	return (
		Math.floor((totalMb - EARLYOOM_FLOOR_MB) / 50) * 50 -
		EARLYOOM_FLOOR_MB -
		DRAW_MARGIN_MB
	);
}

export const NO_WORSE_METHOD =
	"Never switch to a worse method to fit a memory cap; where the job still cannot run, tell the founder what quality would be lost before using another method.";

export const largeJobCommand = (): string => {
	const { scriptPath } = require("./script-path.js");
	return `node ${scriptPath("queue-run.js")} --large <MiB> -- <command>`;
};
