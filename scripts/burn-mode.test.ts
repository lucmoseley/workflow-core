// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BURN,
	buildWithModel,
	dir,
	home,
	MODEL,
	marker,
	modelOf,
	read,
	run,
	settings,
	setUpBurnHome,
	write,
} from "./lib/burn-mode-testkit.ts";

setUpBurnHome();

describe("on", () => {
	it("writes the marker and burn mode's settings into every plan, over hand-set values, dropping a model the routing file does not list and keeping every other key", () => {
		const r = run("on");
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(marker)).toBe(true);
		for (const plan of [".claude", ".claude2"])
			expect(read(plan)).toEqual({
				model: MODEL,
				modelSettings: {
					...BURN.modelSettings,
					"test-opus-2": { effortLevel: "max", other: 1 },
				},
				effortLevel: "medium",
				keep: 1,
			});
	});

	it("re-applies when run while on, so an edited value is rewritten", () => {
		run("on");
		write(".claude", { model: "drifted", keep: 2 });
		expect(run("on").status).toBe(0);
		expect(read(".claude")).toEqual({ ...BURN, keep: 2 });
	});

	it("stops with exit 2, writing nothing, on a routing file that will not load", () => {
		const broken = path.join(dir, "routing.json");
		fs.writeFileSync(broken, JSON.stringify({ models: {} }));
		const before = fs.readFileSync(settings(".claude"), "utf8");
		const r = run("on", home, broken);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("names no alias");
		expect(fs.existsSync(marker)).toBe(false);
		expect(fs.readFileSync(settings(".claude"), "utf8")).toBe(before);
	});

	it("exits 1 naming the plan a failed on could not write, the marker set", () => {
		const plan = path.dirname(settings(".claude2"));
		fs.chmodSync(plan, 0o555);
		const r = run("on");
		fs.chmodSync(plan, 0o755);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(".claude2/settings.json");
		expect(fs.existsSync(marker)).toBe(true);
		expect(modelOf(".claude")).toBe(MODEL);
	});
});

describe("the closing warnings", () => {
	it.each(["on", "off"])(
		"%s says when the dispatch routing and the session effort apply",
		(mode) => {
			const r = run(mode);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(`burn mode: ${mode}`);
			expect(r.stdout).toContain("next Agent call");
			expect(r.stdout).toContain("keeps the effort it started with");
		},
	);
});

describe("the plan dirs", () => {
	it("leaves a non-plan .claude* dir alone through on, status and off", () => {
		fs.rmSync(settings(".claude2"));
		fs.symlinkSync(
			path.relative(path.dirname(settings(".claude2")), settings(".claude")),
			settings(".claude2"),
		);
		fs.mkdirSync(path.join(home, ".claude-exp-a"));
		write(".claude-exp-a", buildWithModel("hand-set"));
		expect(run("on").status).toBe(0);
		expect(modelOf(".claude")).toBe(MODEL);
		expect(modelOf(".claude-exp-a")).toBe("hand-set");
		const listed = run("status").stdout;
		expect(listed).toContain(".claude/settings.json");
		expect(listed).not.toContain(".claude-exp-a");
		expect(listed).not.toContain(".claude2/settings.json");
		expect(run("off").status).toBe(0);
		expect(modelOf(".claude-exp-a")).toBe("hand-set");
	});

	it("finds the plans under a HOME that is itself a symlink", () => {
		const linked = path.join(dir, "linked-home");
		fs.symlinkSync(home, linked);
		expect(run("on", linked).status).toBe(0);
		expect(modelOf(".claude")).toBe(MODEL);
		expect(modelOf(".claude2")).toBe(MODEL);
	});

	it("refuses on, recording nothing, when HOME cannot be read", () => {
		const r = run("on", path.join(dir, "no-such-home"));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`burn-mode: cannot list the plans under ${path.join(dir, "no-such-home")}`,
		);
		expect(fs.existsSync(marker)).toBe(false);
	});
});

describe("usage", () => {
	it("refuses an unknown verb, naming the three it takes", () => {
		const r = run("maybe");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("on|off|status");
	});
});
