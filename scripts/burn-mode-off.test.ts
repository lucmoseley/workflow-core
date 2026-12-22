// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildWithModel,
	dir,
	home,
	MODEL,
	marker,
	modelOf,
	read,
	run,
	STANDARD,
	settings,
	setUpBurnHome,
	write,
} from "./lib/burn-mode-testkit.ts";

setUpBurnHome();

describe("off", () => {
	it("writes the routing file's settings into every plan and removes the marker", () => {
		run("on");
		const r = run("off");
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(marker)).toBe(false);
		expect(read(".claude2")).toEqual({
			model: MODEL,
			modelSettings: {
				...STANDARD.modelSettings,
				"test-opus-2": { effortLevel: "high", other: 1 },
				"unrelated-id": { effortLevel: "max" },
			},
			effortLevel: "medium",
			keep: 1,
		});
	});

	it("re-applies when run while off, over a hand-set value", () => {
		expect(run("off").status).toBe(0);
		write(".claude", { model: "hand-set" });
		expect(run("off").status).toBe(0);
		expect(read(".claude")).toEqual(STANDARD);
	});

	it("stops with exit 2, writing nothing and keeping the marker, on a routing file that will not load", () => {
		run("on");
		write(".claude", buildWithModel("hand-set"));
		const broken = path.join(dir, "routing.json");
		fs.writeFileSync(broken, "{");
		const r = run("off", home, broken);
		expect(r.status).toBe(2);
		expect(fs.existsSync(marker)).toBe(true);
		expect(modelOf(".claude")).toBe("hand-set");
	});

	it("exits 1 naming the plan it could not write, the marker removed, so a second off retries it", () => {
		const plan = path.dirname(settings(".claude2"));
		fs.chmodSync(plan, 0o555);
		const r = run("off");
		fs.chmodSync(plan, 0o755);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("departs from the routing file's settings");
		expect(r.stdout).toContain(".claude2/settings.json");
		expect(fs.existsSync(marker)).toBe(false);
		expect(modelOf(".claude2")).toBe("hand-set");
		expect(modelOf(".claude")).toBe(MODEL);
		expect(run("off").status).toBe(0);
		expect(modelOf(".claude2")).toBe(MODEL);
	});

	it("treats a plan whose settings.json is a symlink to another's as one file", () => {
		fs.rmSync(settings(".claude2"));
		fs.symlinkSync(
			path.relative(path.dirname(settings(".claude2")), settings(".claude")),
			settings(".claude2"),
		);
		const on = run("on");
		expect(on.status).toBe(0);
		const r = run("off");
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("departs");
		expect(modelOf(".claude")).toBe(MODEL);
		const listed = run("status").stdout;
		expect(listed).toContain(".claude/settings.json");
		expect(listed).not.toContain(".claude2/settings.json");
	});

	it("names and skips a plan whose settings.json resolves to nothing", () => {
		fs.rmSync(settings(".claude2"));
		fs.symlinkSync("./gone.json", settings(".claude2"));
		const r = run("on");
		expect(r.status).toBe(0);
		expect(r.stderr.split(".claude2/settings.json")).toHaveLength(2);
		expect(modelOf(".claude")).toBe(MODEL);
	});

	it("names and skips a plan whose settings.json loops", () => {
		fs.rmSync(settings(".claude2"));
		fs.symlinkSync("settings.json", settings(".claude2"));
		const r = run("on");
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(".claude2/settings.json");
		expect(modelOf(".claude")).toBe(MODEL);
	});

	it("is idempotent — off when already off still exits 0", () => {
		expect(run("off").status).toBe(0);
	});
});
