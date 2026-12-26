import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStart, readAll } from "./tree.mjs";
import { findFootprint } from "./verdict.mjs";
import { buildVersion, check, inCopies, measure } from "./version.mjs";

const SEED = "8587";

/** What a version breaks on the inputs a repair may see, one text a failure. Empty where it holds. */
export async function findFailures(n, patch) {
	const item = readAll(n);
	const root = fs.mkdtempSync(
		path.join(process.env.TRIAL_TREES ?? os.tmpdir(), `repair-${n}-`),
	);
	try {
		const start = buildStart(item, path.join(root, "start"));
		const v = buildVersion(item, patch, path.join(root, "version"));
		if (!v.changed) return [];
		const found = [
			...v.edited.map((f) => `${f} was edited`),
			...v.broken.map((b) => `the change ${b}`),
		];
		const got = await check(item, v.tree, start, "repair");
		found.push(...got.failures);
		const cost = async (tree) => {
			const m = await inCopies([tree], (copy) =>
				measure(item, copy, { env: { TRIAL_RUNS: "1", TRIAL_SEED: SEED } }),
			);
			if (m.why) found.push(`the measure failed: ${m.why}`);
			return { figures: [m.figure], box: [[m.boxCpuS]], left: m.left };
		};
		const first = await cost(start);
		if (found.some((f) => f.startsWith("the measure failed")))
			throw new Error(
				`item ${n}: the start code cannot be measured: ${found.at(-1)}`,
			);
		found.push(...findFootprint(item, await cost(v.tree), first));
		return found;
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}
