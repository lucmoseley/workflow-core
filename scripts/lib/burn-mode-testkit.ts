import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";

export const SCRIPT = path.resolve(__dirname, "../burn-mode.sh");

export const FIXTURE = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);

export const STANDARD = {
	model: "test-haiku-1[1m]",
	modelSettings: {
		"test-haiku-1": { effortLevel: "low" },
		"test-haiku-0": { effortLevel: "low" },
		"test-opus-2": { effortLevel: "high" },
		"test-opus-1": { effortLevel: "high" },
		opusish: { effortLevel: "high" },
	},
};

export const BURN = {
	...STANDARD,
	modelSettings: {
		...STANDARD.modelSettings,
		"test-opus-2": { effortLevel: "max" },
		"test-opus-1": { effortLevel: "max" },
		opusish: { effortLevel: "max" },
	},
};

export const MODEL = STANDARD.model;

export let dir: string;

export let home: string;

export let marker: string;

export let stub: string;

export const settings = (plan: string) =>
	path.join(home, plan, "settings.json");

export const read = (plan: string) =>
	JSON.parse(fs.readFileSync(settings(plan), "utf8"));

export const modelOf = (plan: string) => read(plan).model;

export const write = (plan: string, json: object) =>
	fs.writeFileSync(settings(plan), JSON.stringify(json));

export const buildWithModel = (model: string) => ({ model });

export const run = (arg: string, asHome = home, routing = FIXTURE) => {
	const r = spawnSync(SCRIPT, [arg], {
		encoding: "utf8",
		env: {
			...process.env,
			HOME: asHome,
			WFC_BURN_MARKER: marker,
			WFC_CLAUDE_BIN: stub,
			WFC_MODEL_ROUTING: routing,
		},
	});
	if (r.status === null) throw new Error(`script did not run: ${r.error}`);
	return r;
};

export function setUpBurnHome(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "burn-mode-"));
		home = path.join(dir, "home");
		marker = path.join(dir, "burn-mode");
		stub = path.join(dir, "claude");
		fs.writeFileSync(stub, "#!/bin/sh\nprintf '[]'\n", { mode: 0o755 });
		for (const plan of [".claude", ".claude2"]) {
			fs.mkdirSync(path.join(home, plan), { recursive: true });
			write(plan, {
				model: "hand-set",
				modelSettings: {
					"test-opus-2": { effortLevel: "low", other: 1 },
					"unrelated-id": { effortLevel: "max" },
				},
				effortLevel: "medium",
				keep: 1,
			});
		}
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
