// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	isNodeStep,
	isSetupNodeStep,
	loadWorkflow,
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
