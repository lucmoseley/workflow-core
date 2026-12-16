import fs from "node:fs";
import { createRequire } from "node:module";

const yaml: { load: (text: string) => unknown } = createRequire(
	import.meta.url,
)("js-yaml");

export interface Step {
	id?: string;
	name?: string;
	if?: string;
	"continue-on-error"?: unknown;
	uses?: string;
	run?: string;
	env?: Record<string, unknown>;
	with?: Record<string, unknown>;
}

export interface Job {
	name?: string;
	if?: string;
	env?: Record<string, unknown>;
	strategy?: {
		matrix?: Record<string, unknown[]> & {
			include?: Record<string, unknown>[];
		};
	};
	steps?: Step[];
}

export interface Workflow {
	name?: string;
	env?: Record<string, unknown>;
	on?: {
		schedule?: { cron: string }[];
		workflow_dispatch?: { inputs?: Record<string, { type?: string }> };
	};
	jobs: Record<string, Job>;
}

export interface CompositeAction {
	runs?: { steps?: Step[] };
}

const RUNS_NODE = /(^|[\s;&|(])(node|npm|npx)\s/m;

export const isNodeStep = (step: Step) =>
	step.uses === "./.github/actions/node-deps" || RUNS_NODE.test(step.run ?? "");

export const isSetupNodeStep = (step: Step) =>
	step.uses?.startsWith("actions/setup-node@") ?? false;

export function parseWorkflow(text: string): Workflow {
	return yaml.load(text) as Workflow;
}

export function loadWorkflow(file: string): Workflow {
	return parseWorkflow(fs.readFileSync(file, "utf8"));
}

export function loadAction(file: string): CompositeAction {
	return yaml.load(fs.readFileSync(file, "utf8")) as CompositeAction;
}
