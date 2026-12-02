// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderCiWorkflow } from "./lib/adopter-ci.js";
import { renderLanderWorkflows } from "./lib/lander-workflows.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	isNodeStep,
	isSetupNodeStep,
	loadWorkflow,
	parseWorkflow,
	type Workflow,
} from "./lib/workflow-yaml-testkit.ts";

const WORKFLOWS = path.join(ROOT, ".github/workflows");
const actionsExpression = (expr: string) => `\${{ ${expr} }}`;
const CACHE = `${actionsExpression("github.workspace")}/../node-compile-cache`;

const repoWorkflows = (): [string, Workflow][] =>
	fs
		.readdirSync(WORKFLOWS)
		.filter((f) => /\.ya?ml$/.test(f))
		.map((f) => [f, loadWorkflow(path.join(WORKFLOWS, f))]);

const adopterWorkflows = (): [string, Workflow][] => [
	[
		"workflow-core-ci.yml",
		parseWorkflow(renderCiWorkflow({ runner: "ubuntu-slim" })),
	],
	...renderLanderWorkflows({
		commands: { full_test: "npm test" } as never,
		fullTestShards: 2,
		ci: undefined,
	}).map(({ rel, body }): [string, Workflow] => [rel, parseWorkflow(body)]),
];

const effectiveCacheByNodeJob = (workflows: [string, Workflow][]) =>
	workflows.flatMap(([file, wf]) =>
		Object.entries(wf.jobs)
			.filter(([, job]) =>
				(job.steps ?? []).some((s) => isNodeStep(s) || isSetupNodeStep(s)),
			)
			.map(([name, job]) => ({
				job: `${file} ${name}`,
				cache: job.env?.NODE_COMPILE_CACHE ?? wf.env?.NODE_COMPILE_CACHE,
			})),
	);

describe("Node's compile cache in every core-owned workflow job that runs node", () => {
	it.each([
		["this repo's .github/workflows", repoWorkflows],
		["the adopter workflows the upgrade renders", adopterWorkflows],
	])("is set outside the checkout in %s", (_, read) => {
		const jobs = effectiveCacheByNodeJob(read());
		expect(jobs.length).toBeGreaterThan(0);
		for (const { job, cache } of jobs) expect(cache, job).toBe(CACHE);
	});
});
