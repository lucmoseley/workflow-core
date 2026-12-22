// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	FIXTURE,
	home,
	MODEL,
	run,
	SCRIPT,
	STANDARD,
	settings,
	setUpBurnHome,
	stub,
	write,
} from "./lib/burn-mode-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";

setUpBurnHome();

describe("the closing warnings", () => {
	it("status prints none of it", () => {
		expect(run("status").stdout).not.toContain("next Agent call");
	});
});

describe("status", () => {
	it("reports off and each plan's model without writing", () => {
		run("off");
		const before = fs.readFileSync(settings(".claude"), "utf8");
		const r = run("status");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("burn mode: off");
		expect(r.stdout).toContain(`model=${MODEL}`);
		expect(r.stdout).not.toContain("not the");
		expect(fs.readFileSync(settings(".claude"), "utf8")).toBe(before);
	});

	it("names a plan whose model departs from the routing file's", () => {
		run("on");
		write(".claude2", { ...STANDARD, model: "hand-set" });
		const r = run("status");
		expect(r.stdout).toContain("burn mode: on");
		expect(r.stdout).toMatch(
			new RegExp(
				`\\.claude2/settings\\.json.*not the routing file's model, ${MODEL.replace(/[[\]]/g, "\\$&")}`,
			),
		);
		expect(r.stdout).not.toMatch(/\.claude\/settings\.json.*not the/);
	});

	it("names a plan whose written effort departs, and one with the entry missing", () => {
		run("off");
		write(".claude", {
			...STANDARD,
			modelSettings: {
				...STANDARD.modelSettings,
				opusish: { effortLevel: "max" },
			},
		});
		const { "test-haiku-0": _gone, ...rest } = STANDARD.modelSettings;
		write(".claude2", { ...STANDARD, modelSettings: rest });
		const r = run("status");
		expect(r.stdout).toContain(
			"opusish effortLevel=max, not the routing file's effort, high",
		);
		expect(r.stdout).toContain(
			"test-haiku-0 effortLevel=absent, not the routing file's effort, low",
		);
	});

	it("names a plan absent a model key as absent, and one that will not parse", () => {
		write(".claude", {});
		fs.writeFileSync(settings(".claude2"), "{");
		const r = run("status");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("model=absent");
		expect(r.stdout).toContain("settings will not parse");
	});
});

describe("the marker is one per machine, not one per checkout", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);
	const repo = (name: string) => emptyRepo.instantiate(path.join(dir, name));

	const runIn = (at: string, arg: string) => {
		const { CLAUDE_PROJECT_DIR: _drop, ...env } = process.env;
		return spawnSync(SCRIPT, [arg], {
			cwd: at,
			encoding: "utf8",
			env: {
				...env,
				HOME: home,
				WFC_BURN_MARKER: "",
				WFC_CLAUDE_BIN: stub,
				WFC_MODEL_ROUTING: FIXTURE,
			},
		});
	};

	it("an on in one checkout is ended by an off in another", () => {
		const a = repo("checkout-a");
		const b = repo("checkout-b");
		expect(runIn(a, "on").status).toBe(0);
		expect(runIn(b, "status").stdout).toContain("burn mode: on");
		expect(runIn(b, "off").status).toBe(0);
		expect(runIn(a, "status").stdout).toContain("burn mode: off");
	});

	it("writes it beside the settings files it is the record for", () => {
		runIn(repo("checkout-c"), "on");
		expect(fs.existsSync(path.join(home, ".claude", ".burn-mode"))).toBe(true);
	});
});
