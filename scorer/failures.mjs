import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStart, readAll } from "./tree.mjs";
import { findFootprint, gainOf, median } from "./verdict.mjs";
import { buildVersion, check, inCopies, measure } from "./version.mjs";

export const SEED = "8587"; // guess, #8587
const MEASURES = 3; // guess, #8588: as many as a score takes

async function measureTwice(item, tree, options) {
	const read = () => inCopies([tree], (copy) => measure(item, copy, options));
	const m = await read();
	return m.why ? read() : m;
}

async function readFigures(item, trees, command) {
	const figures = trees.map(() => []);
	for (let i = 0; i < MEASURES; i++)
		for (const [k, tree] of trees.entries()) {
			const m = await measureTwice(item, tree, {
				command,
				env: { TRIAL_RUNS: "1", TRIAL_SEED: `${SEED}${i}` },
			});
			figures[k].push(m.figure);
		}
	return figures.map(median);
}

async function withTrees(n, patch, use) {
	const item = readAll(n);
	const root = fs.mkdtempSync(
		path.join(process.env.TRIAL_TREES ?? os.tmpdir(), `repair-${n}-`),
	);
	try {
		const start = buildStart(item, path.join(root, "start"));
		const v = buildVersion(item, patch, path.join(root, "version"));
		return await use(item, start, v);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

/** What a real session would know of a version: its failures and its gain, never on the scoring inputs. */
export async function readKept(n, patch, breaks) {
	const failures = breaks ?? (await findFailures(n, patch));
	return withTrees(n, patch, async (item, start, v) => {
		if (!v.changed) return { failures: failures.length, gain: 1 };
		const [before, after] = await readFigures(item, [start, v.tree]);
		if (!(before > 0))
			throw new Error(`item ${n}: the start code gave no figure`);
		const gain = gainOf(before, after, item.better);
		return {
			failures: failures.length + (gain > 0 ? 0 : 1),
			before,
			after,
			gain: gain > 0 ? gain : null,
		};
	});
}

export const findFailures = (n, patch) =>
	withTrees(n, patch, async (item, start, v) => {
		if (!v.changed) return [];
		const found = [
			...v.edited.map((f) => `${f} was edited`),
			...v.broken.map((b) => `the change ${b}`),
		];
		const cost = async (tree) => {
			const m = await measureTwice(item, tree, {
				env: { TRIAL_RUNS: "1", TRIAL_SEED: SEED },
			});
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
		if (item.beside) {
			const [was, is] = await readFigures(
				item,
				[start, v.tree],
				item.beside.measure,
			);
			if (!(was > 0))
				throw new Error(`item ${n}: the start code gave no side cost`);
			if (!(is / was <= item.beside.most))
				found.push(
					`${item.beside.what} is ${(is / was).toFixed(2)} times the start's, at most ${item.beside.most}`,
				);
		}
		const got = await check(item, v.tree, start, "repair");
		return [...found, ...got.failures];
	});
