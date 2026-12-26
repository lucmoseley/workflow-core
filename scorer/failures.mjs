import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStart, readAll } from "./tree.mjs";
import { findFootprint } from "./verdict.mjs";
import { buildVersion, check, inCopies, measure } from "./version.mjs";

export const SEED = "8587"; // guess, #8587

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
		const cost = async (tree) => {
			const m = await inCopies([tree], (copy) =>
				measure(item, copy, { env: { TRIAL_RUNS: "1", TRIAL_SEED: SEED } }),
			);
			return {
				why: m.why,
				figures: [m.figure],
				box: [[m.boxCpuS]],
				left: m.left,
			};
		};
		const first = await cost(start);
		if (first.why)
			throw new Error(
				`item ${n}: the start code cannot be measured: ${first.why}`,
			);
		const now = await cost(v.tree);
		if (now.why) found.push(`the measure failed: ${now.why}`);
		found.push(...findFootprint(item, now, first));
		const got = await check(item, v.tree, start, "repair");
		return [...found, ...got.failures];
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}
