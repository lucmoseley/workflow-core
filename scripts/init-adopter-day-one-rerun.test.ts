// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	init,
	initialised,
	made,
	readConfig,
	readSettings,
	repo,
	write,
} from "./init-adopter-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("a complete day-one config (#715)", () => {
	it("says --corpus went unwritten over a kept config", () => {
		const { dir, git } = repo();
		git("remote", "add", "origin", "https://github.com/acme/widget.git");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		const r = init(dir, "--corpus", "acme/rulings", "--no-tracker");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("corpus   NOT written");
		expect(readConfig(dir)).not.toHaveProperty("corpus");
	});

	it("reports a kept config's commands on a re-run, not a search it never made", () => {
		const { dir } = initialised();
		write(dir, "package.json", JSON.stringify({ scripts: { test: "x" } }));
		const r = init(dir, "--no-tracker");
		expect(r.stdout).toContain(
			"commands none declared in .claude/workflow-core.json",
		);
	});

	it.each([
		["package.json", "package.json does not parse"],
		[".claude/workflow-core.json", "workflow-core.json does not parse"],
	])(
		"refuses a %s that does not parse, naming the file, rather than reading it as empty",
		(rel, said) => {
			const { dir } = repo();
			write(dir, rel, "{ not json");
			const r = init(dir, "--founder", "A Founder", "--no-tracker");
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(said);
		},
	);

	it("refuses a workflow-core.json that holds no JSON object, rather than reading it as a config", () => {
		const { dir } = repo();
		write(dir, ".claude/workflow-core.json", "[]");
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("workflow-core.json holds no JSON object");
	});

	it("switches a module on when its config's modules is edited and init re-run (#708 Q4)", () => {
		const { dir } = initialised();
		const edited = readConfig(dir);
		edited.modules = ["roadmap"];
		write(dir, ".claude/workflow-core.json", JSON.stringify(edited));
		const r = init(dir, "--no-tracker");
		expect(r.status).toBe(0);
		expect(fs.existsSync(path.join(dir, "docs/reference-roadmap.html"))).toBe(
			true,
		);
	});

	it("switches a module on by the reference file's own instruction, keeping the plugin pin (#730)", () => {
		const { dir, git } = repo();
		expect(
			init(
				dir,
				"--founder",
				"A Founder",
				"--no-tracker",
				"--marketplace-ref",
				"v1.2.3",
			).status,
		).toBe(0);
		const readRules = () =>
			fs.readFileSync(path.join(dir, ".claude/workflow-core.md"), "utf8");
		const said = fs
			.readFileSync(
				path.join(dir, ".claude/workflow-core.reference.md"),
				"utf8",
			)
			.match(
				/add it to `modules` in `\.claude\/workflow-core\.json`, then run `(node \S+\/scripts\/init-adopter\.js[^`]*)`/,
			);
		expect(said?.[1]).toBe(
			`node ${CORE}/scripts/init-adopter.js --no-plugin-install`,
		);
		// #2240
		const roadmapLines = fs
			.readFileSync(
				path.join(CORE, "scripts/templates/adopter/session-rules.md"),
				"utf8",
			)
			.split("\n")
			.flatMap((line) => line.match(/^- \[roadmap\] (.+)$/)?.[1] ?? []);
		expect(roadmapLines.length).toBeGreaterThan(0);
		for (const line of roadmapLines) expect(readRules()).not.toContain(line);
		const edited = readConfig(dir);
		edited.modules = ["roadmap"];
		write(dir, ".claude/workflow-core.json", JSON.stringify(edited));
		const env = { ...buildEnvSkippingPypdfProbe() };
		delete env.CLAUDE_PROJECT_DIR;
		const r = spawnSync("bash", ["-c", `${said?.[1]} --no-tracker`], {
			cwd: dir,
			encoding: "utf8",
			env,
		});
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(path.join(dir, "docs/reference-roadmap.html"))).toBe(
			true,
		);
		for (const line of roadmapLines) expect(readRules()).toContain(line);
		git("add", "-A");
		const gate = runInProcess(path.join(CORE, "scripts/check-doc-map.js"), [], {
			cwd: dir,
			env,
		});
		expect(gate.status, `${gate.stdout}${gate.stderr}`).toBe(0);
		expect(
			readSettings(dir).extraKnownMarketplaces["workflow-core"].source,
		).toEqual(expect.objectContaining({ source: "url", ref: "v1.2.3" }));
	});

	it("adds no pin on a re-run of an unpinned install (#730)", () => {
		const { dir } = initialised();
		const r = init(dir, "--no-tracker");
		expect(r.status, r.stderr).toBe(0);
		expect(
			readSettings(dir).extraKnownMarketplaces["workflow-core"].source,
		).toEqual({
			source: "directory",
			path: CORE,
		});
	});

	it("keeps a directory source's declared checkout on a bare re-run from another plugin root (#731)", () => {
		const { dir } = initialised();
		const readSource = () =>
			readSettings(dir).extraKnownMarketplaces["workflow-core"].source;
		const declareSource = (declared: object) => {
			const edited = readSettings(dir);
			edited.extraKnownMarketplaces["workflow-core"].source = declared;
			write(dir, ".claude/settings.json", JSON.stringify(edited));
		};
		const declarePath = (at: string) =>
			declareSource({ source: "directory", path: at });
		const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "checkout-"));
		made.push(checkout);
		const env = { ...buildEnvSkippingPypdfProbe() };
		delete env.CLAUDE_PROJECT_DIR;
		delete env.CLAUDE_PLUGIN_ROOT;
		const bare = () =>
			adoptWith(["--no-plugin-install", "--no-tracker"], {
				cwd: dir,
				env,
			});
		declarePath(checkout);
		const kept = bare();
		expect(kept.status, kept.stderr).toBe(0);
		expect(readSource()).toEqual({ source: "directory", path: checkout });
		declarePath(path.join(checkout, "gone"));
		expect(bare().status).toBe(0);
		expect(readSource()).toEqual({ source: "directory", path: CORE });
		declarePath(checkout);
		expect(init(dir, "--no-tracker").status).toBe(0);
		expect(readSource()).toEqual({ source: "directory", path: CORE });
		declareSource({
			source: "git",
			url: "https://example.invalid/x.git",
			ref: "v1.2.3",
		});
		expect(bare().status).toBe(0);
		expect(readSource()).toEqual(
			expect.objectContaining({ source: "url", ref: "v1.2.3" }),
		);
	});
});
