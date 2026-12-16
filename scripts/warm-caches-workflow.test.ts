// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	isNodeStep,
	isSetupNodeStep,
	loadWorkflow,
	type Step,
} from "./lib/workflow-yaml-testkit.ts";

const WORKFLOWS = path.join(ROOT, ".github/workflows");
const WARM = "warm-caches.yml";
const load = (file: string) => loadWorkflow(path.join(WORKFLOWS, file));

// A bare major is satisfied by any matching Node in the runner's tool cache:
// https://github.com/actions/setup-node/blob/main/docs/advanced-usage.md#check-latest-version
it("sets up Node at the engines floor in every workflow and warms that one", () => {
	const pkg = JSON.parse(
		fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
	);
	const floor = /^>=(\d+\.\d+\.\d+)$/.exec(pkg.engines.node)?.[1];
	expect(floor, `engines.node is ${pkg.engines.node}`).toBeDefined();
	const range = `^${floor}`;
	const warmed = load(WARM).jobs["node-deps"]?.strategy?.matrix?.node ?? [];
	expect(warmed.map(String)).toEqual([range]);
	let seen = 0;
	for (const file of fs.readdirSync(WORKFLOWS)) {
		if (file === WARM || !/\.ya?ml$/.test(file)) continue;
		for (const [name, job] of Object.entries(load(file).jobs)) {
			const steps = job.steps ?? [];
			const at = steps.findIndex(isSetupNodeStep);
			// The runner image's preinstalled Node can sit below the engines floor:
			// https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md
			const firstUse = steps.findIndex(isNodeStep);
			if (firstUse !== -1)
				expect(
					at >= 0 && at < firstUse,
					`${file} ${name} sets up no Node before its first use`,
				).toBe(true);
			const setup = steps[at];
			if (!setup) continue;
			seen++;
			expect(String(setup.with?.["node-version"]), `${file} ${name}`).toBe(
				range,
			);
		}
	}
	expect(seen).toBeGreaterThan(0);
});

it("warms image-binary for every image and binary a caller pins", () => {
	const actions = path.join(ROOT, ".github/actions");
	const files = [
		...fs
			.readdirSync(WORKFLOWS)
			.filter((f) => /\.ya?ml$/.test(f) && f !== WARM)
			.map((f) => path.join(WORKFLOWS, f)),
		...fs
			.readdirSync(actions)
			.map((d) => path.join(actions, d, "action.yml"))
			.filter((f) => fs.existsSync(f)),
	];
	const callers = new Set<string>();
	for (const file of files) {
		const doc = loadWorkflow(file) as unknown as {
			jobs?: Record<string, { steps?: Step[] }>;
			runs?: { steps?: Step[] };
		};
		const steps = [
			...Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []),
			...(doc.runs?.steps ?? []),
		];
		for (const step of steps)
			if (step.uses === "./.github/actions/image-binary")
				callers.add(`${step.with?.image} ${step.with?.binary}`);
	}
	const include = (load(WARM).jobs["image-binary"]?.strategy?.matrix
		?.include ?? []) as { image: string; binary: string }[];
	expect(callers.size).toBeGreaterThan(0);
	expect(new Set(include.map((e) => `${e.image} ${e.binary}`))).toEqual(
		callers,
	);
});
