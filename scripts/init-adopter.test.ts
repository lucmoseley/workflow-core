// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	init,
	initIn,
	initialised,
	initProgram,
	made,
	repo,
	SCRIPT,
} from "./init-adopter-fixture.ts";
import { renderHookShim, TOOLS } from "./lib/adopter-skeleton.js";
import { skeletonPaths } from "./lib/core-owned-files.js";
import { RUFF_INSTALL } from "./lib/formatters.js";
import { initPaths } from "./lib/init-adopter-core.js";
import { runInProcess } from "./lib/run-in-process.js";
import { MODULES } from "./lib/workflow-core-config.js";

describe("init in a fresh repository", () => {
	it("refuses without a founder, the config's one required key", () => {
		const { dir } = repo();
		const r = init(dir, "--no-tracker");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--founder is required");
	});

	it("writes nothing under --dry-run", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker", "--dry-run");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("would   write .claude/workflow-core.md");
		expect(fs.existsSync(path.join(dir, "CLAUDE.md"))).toBe(false);
		expect(fs.existsSync(path.join(dir, ".claude"))).toBe(false);
	});

	it("names every missing tool, on a PATH that supplies none of them", () => {
		// #239
		const { dir } = repo();
		const { WFC_GITLEAKS: _unused, WFC_PYTHON: _python, ...rest } = process.env;
		const env = { ...rest, PATH: "" };
		const r = adoptWith(
			[
				"--root",
				dir,
				"--plugin-root",
				CORE,
				"--founder",
				"A",
				"--no-tracker",
				"--dry-run",
			],
			{ cwd: dir, env },
		);
		expect(r.status).toBe(0);
		const line = r.stdout
			.split("\n")
			.find((l) => l.startsWith("MISSING tools"));
		expect(line).toBeDefined();
		for (const tool of [
			"shellcheck",
			"actionlint",
			"jq",
			"gitleaks",
			"gh",
			"playwright",
			"pypdf",
		]) {
			expect(line).toContain(tool);
		}
		expect(line).not.toContain("ruff");
		expect(r.stdout).toContain(
			`MISSING ruff — the format gate refuses the first commit, which stages scripts/browse.py (#1463); install it: ${RUFF_INSTALL}`,
		);
	});

	it("finds gitleaks through WFC_GITLEAKS on a PATH that supplies none of the tools (#239)", () => {
		const { dir } = repo();
		const stub = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-gitleaks-"));
		made.push(stub);
		const bin = path.join(stub, "gitleaks-elsewhere");
		fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		const r = runInProcess(
			SCRIPT,
			[
				"--root",
				dir,
				"--plugin-root",
				CORE,
				"--founder",
				"A",
				"--no-tracker",
				"--dry-run",
			],
			{
				cwd: dir,
				env: {
					...buildEnvSkippingPypdfProbe(),
					PATH: "",
					WFC_GITLEAKS: bin,
					WFC_PYTHON: path.join(stub, "no-python"),
				},
			},
		);
		expect(r.status).toBe(0);
		const line = r.stdout
			.split("\n")
			.find((l) => l.startsWith("MISSING tools"));
		expect(line).toBeDefined();
		expect(line).not.toContain("gitleaks");
		for (const tool of TOOLS.filter((t) => t !== "gitleaks" && t !== "ruff")) {
			expect(line).toContain(tool);
		}
	});

	it("says so where the PATH supplies every one of them", () => {
		const { dir } = repo();
		const stub = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-bin-"));
		made.push(stub);
		for (const tool of [...TOOLS, "python3"]) {
			fs.writeFileSync(path.join(stub, tool), "#!/bin/sh\nexit 0\n", {
				mode: 0o755,
			});
		}
		const r = adoptWith(
			[
				"--root",
				dir,
				"--plugin-root",
				CORE,
				"--founder",
				"A",
				"--no-tracker",
				"--dry-run",
			],
			{
				cwd: dir,
				env: {
					...buildEnvSkippingPypdfProbe(),
					PATH: stub,
					WFC_PYTHON: path.join(stub, "python3"),
				},
			},
		);
		expect(r.stdout).toContain(`tools    all present: ${TOOLS.join(", ")}`);
	});

	it("writes the settings keys onto whatever the install left", () => {
		const { dir } = repo();
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude/settings.json"),
			JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }),
		);
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		const settings = JSON.parse(
			fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
		);
		expect(settings.permissions.allow).toEqual(["Bash(ls)"]);
		expect(settings.outputStyle).toBe("workflow-core:Core voice");
		expect(settings.permissions.deny).toContain("Bash(gh auth token*)");
		expect(settings.enabledPlugins).toHaveProperty(
			"workflow-core@workflow-core",
		);
	});

	it.each([
		["a bare run", [], undefined],
		["--refill-panel", ["--refill-panel"], true],
	])(
		"sets refillPanel in the config only on request (#8677): %s",
		(_, extra, value) => {
			const { dir } = repo();
			const r = init(dir, "--founder", "A", "--no-tracker", ...extra);
			expect(r.status).toBe(0);
			const config = JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
			);
			expect(config.refillPanel).toBe(value);
		},
	);

	it.each([
		["adds the key it lacks", {}, true],
		["keeps the value it states", { refillPanel: false }, false],
	])(
		"over a config already written, --refill-panel %s (#8677)",
		(_, held, value) => {
			const { dir } = repo();
			const file = path.join(dir, ".claude/workflow-core.json");
			fs.mkdirSync(path.dirname(file));
			fs.writeFileSync(
				file,
				JSON.stringify({ contract: 1, founder: "A", ...held }),
			);
			const r = init(dir, "--founder", "A", "--no-tracker", "--refill-panel");
			expect(r.status).toBe(0);
			expect(JSON.parse(fs.readFileSync(file, "utf8")).refillPanel).toBe(value);
		},
	);

	it("anchors the hooks in the ADOPTER's tree, not the session's own", () => {
		// #5
		const { dir } = repo();
		const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-else-"));
		made.push(elsewhere);
		const r = initIn(
			{ ...buildEnvSkippingPypdfProbe(), CLAUDE_PROJECT_DIR: elsewhere },
			dir,
			"--founder",
			"A",
			"--no-tracker",
		);
		expect(r.status).toBe(0);
		const anchors = JSON.parse(
			fs.readFileSync(
				path.join(dir, ".claude/guard-registry-anchors.json"),
				"utf8",
			),
		);
		const hooks = fs
			.readdirSync(path.join(dir, ".husky"), { withFileTypes: true })
			.filter((e) => e.isFile() && !e.name.includes("."))
			.map((e) => `.husky/${e.name}`);
		expect(hooks.length).toBeGreaterThan(0);
		expect(Object.keys(anchors).filter((g) => g.startsWith(".husky/"))).toEqual(
			hooks.sort(),
		);
		expect(
			fs.existsSync(
				path.join(elsewhere, ".claude/guard-registry-anchors.json"),
			),
		).toBe(false);
	});

	it("refuses rather than overwrite a settings file that does not parse", () => {
		const { dir } = repo();
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(path.join(dir, ".claude/settings.json"), "{ nope,\n");
		const r = initProgram(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("does not parse");
		expect(
			fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
		).toBe("{ nope,\n");
	});

	it("keeps the repo-owned half and rewrites the core-owned half", () => {
		const { dir } = initialised();
		fs.appendFileSync(path.join(dir, "CLAUDE.md"), "\n- the adopter's own\n");
		const rules = path.join(dir, ".claude/workflow-core.md");
		const marker = fs.readFileSync(rules, "utf8").split("\n")[0];
		fs.writeFileSync(rules, `${marker}\nclobbered\n`);
		const again = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("kept    CLAUDE.md");
		expect(again.stdout).toContain("rewrote .claude/workflow-core.md");
		expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toContain(
			"the adopter's own",
		);
		expect(fs.readFileSync(rules, "utf8")).toContain(
			"Workflow core — session rules",
		);
	});

	it("leaves a rules file that does not open on the CORE-OWNED marker, and says so (#1501)", () => {
		const { dir } = initialised();
		const rules = path.join(dir, ".claude/workflow-core.md");
		fs.writeFileSync(rules, "the adopter's own\n");
		const again = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(again.status).toBe(0);
		expect(again.stdout).toContain(
			"skipped .claude/workflow-core.md — it does not open on the CORE-OWNED marker",
		);
		expect(fs.readFileSync(rules, "utf8")).toBe("the adopter's own\n");
	});

	it("copies the browser helper in executable, and deliberately registers nothing (#133)", () => {
		const { dir } = initialised();
		const at = path.join(dir, "scripts/browse.py");
		const body = fs.readFileSync(at, "utf8");
		expect(body).toBe(
			fs.readFileSync(path.join(CORE, "scripts/browse.py"), "utf8"),
		);
		expect(fs.statSync(at).mode & 0o111).toBeTruthy();
		const sidecar = JSON.parse(
			fs.readFileSync(path.join(dir, "docs/doc-map-classes.json"), "utf8"),
		);
		expect(sidecar["scripts/browse.py"]).toBeUndefined();
	});

	it("copies in the resolver the hook shims run, byte-identical to the core's (#1839)", () => {
		const { dir } = initialised();
		expect(
			fs.readFileSync(path.join(dir, "scripts/lib/resolve-core.js"), "utf8"),
		).toBe(
			fs.readFileSync(path.join(CORE, "scripts/lib/resolve-core.js"), "utf8"),
		);
	});

	it("gives no resolve_core.py to an adopter holding none, though the core carries one (#5718)", () => {
		const { dir } = initialised();
		expect(fs.existsSync(path.join(CORE, "scripts/lib/resolve_core.py"))).toBe(
			true,
		);
		expect(fs.existsSync(path.join(dir, "scripts/lib/resolve_core.py"))).toBe(
			false,
		);
	});

	it("leaves resolve_core.py out of a dry run's pathspec where the adopter holds none (#5718)", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker", "--dry-run");
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toMatch(/git add -N .*resolve-core\.js/);
		expect(r.stdout).not.toContain("resolve_core.py");
	});

	it("rewrites a held resolve_core.py on a re-run and keeps it in a dry run's pathspec (#5718)", () => {
		const { dir } = initialised();
		const held = path.join(dir, "scripts/lib/resolve_core.py");
		fs.writeFileSync(held, "# a v3.0.0 copy\n");
		const dry = init(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--dry-run",
		);
		expect(dry.status, dry.stderr).toBe(0);
		expect(dry.stdout).toMatch(/git add -N .*scripts\/lib\/resolve_core\.py/);
		const again = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(again.status, again.stderr).toBe(0);
		expect(fs.readFileSync(held, "utf8")).toBe(
			fs.readFileSync(path.join(CORE, "scripts/lib/resolve_core.py"), "utf8"),
		);
	});

	it("replaces an adopter's edit to the browser helper on a re-run (#133)", () => {
		const { dir } = initialised();
		fs.writeFileSync(path.join(dir, "scripts/browse.py"), "clobbered\n");
		const again = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(again.status).toBe(0);
		expect(fs.readFileSync(path.join(dir, "scripts/browse.py"), "utf8")).toBe(
			fs.readFileSync(path.join(CORE, "scripts/browse.py"), "utf8"),
		);
	});

	it("leaves an adopter's .husky/pre-commit.local byte-identical on a re-run (#437)", () => {
		const { dir } = initialised();
		const local = path.join(dir, ".husky/pre-commit.local");
		const body = '# mine\nnode scripts/own-gate.js || exit "$?"\n';
		fs.writeFileSync(local, body);
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(fs.readFileSync(local, "utf8")).toBe(body);
		expect(fs.readFileSync(path.join(dir, ".husky/pre-commit"), "utf8")).toBe(
			renderHookShim("pre-commit"),
		);
	});

	it("skips the roadmap triple with the module off", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.stdout).toContain('skipped the roadmap triple — module "roadmap"');
		expect(fs.existsSync(path.join(dir, "docs/reference-roadmap.html"))).toBe(
			false,
		);
		expect(fs.existsSync(path.join(dir, "docs/doc-map.md"))).toBe(true);
	});

	// #5296
	it("writes a doc map holding the shed ledger under the heading the doc-map gate reads", () => {
		const { dir } = repo();
		init(dir, "--founder", "A Founder", "--no-tracker");
		expect(fs.readFileSync(path.join(dir, "docs/doc-map.md"), "utf8")).toMatch(
			/^## Capture and placement — where a settled fact goes\n[\s\S]*^### 5\. Sheds paid — the ledger$/m,
		);
	});

	it("writes the roadmap, its digest and its register when the module is on", () => {
		const { dir } = repo();
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--modules",
			"roadmap",
			"--category",
			"tech=Tech & Stack",
			"--no-tracker",
		);
		expect(r.status).toBe(0);
		const digest = fs.readFileSync(
			path.join(dir, "docs/roadmap-digest.md"),
			"utf8",
		);
		// #7
		const { version: pluginVersion } = JSON.parse(
			fs.readFileSync(path.join(CORE, ".claude-plugin/plugin.json"), "utf8"),
		);
		const [major, minor = "0"] = String(pluginVersion).split(".");
		expect(digest).toContain("5 cards");
		expect(digest).toMatch(new RegExp(`^v${major}\\.${minor} · updated `, "m"));
		expect(
			fs.readFileSync(path.join(dir, "docs/reference-roadmap.html"), "utf8"),
		).toContain('tech:"Tech & Stack"');
		expect(fs.existsSync(path.join(dir, "docs/called-cards.md"))).toBe(true);
		const sidecar = JSON.parse(
			fs.readFileSync(path.join(dir, "docs/doc-map-classes.json"), "utf8"),
		);
		expect(sidecar["docs/reference-roadmap.html"].class).toBe(
			"source-of-truth",
		);
		expect(
			fs.readFileSync(path.join(dir, "docs/doc-map.md"), "utf8"),
		).toContain("`docs/reference-roadmap.html`");
	});

	it("writes no file for governance: no archive folder, manual, cycle log or §A row (#414)", () => {
		const readFiles = (dir: string): string[] =>
			fs
				.readdirSync(dir, { recursive: true, encoding: "utf8" })
				.filter((f) => !f.startsWith(".git/") && f !== ".git")
				.sort();
		const plain = repo().dir;
		const governed = repo().dir;
		expect(init(plain, "--founder", "A Founder", "--no-tracker").status).toBe(
			0,
		);
		expect(
			init(
				governed,
				"--founder",
				"A Founder",
				"--modules",
				"governance",
				"--no-tracker",
			).status,
		).toBe(0);
		expect(readFiles(governed)).toEqual(readFiles(plain));
		for (const p of ["docs/operating-manual.md", "docs/cycle-log.md"])
			expect(fs.existsSync(path.join(governed, p))).toBe(false);
		const readSidecar = (dir: string) =>
			fs.readFileSync(path.join(dir, "docs/doc-map-classes.json"), "utf8");
		expect(readSidecar(governed)).toBe(readSidecar(plain));
	});

	it("refuses an unknown module rather than writing half a skeleton", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--modules", "roadmpa");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown module");
		expect(fs.existsSync(path.join(dir, "CLAUDE.md"))).toBe(false);
	});
});

describe("the skeleton pathspec", () => {
	it("covers every path init can write, under every module at once", () => {
		const uncovered = initPaths([...MODULES]).filter(
			(p: string) =>
				!skeletonPaths(() => true).some(
					(s) => p === s || p.startsWith(`${s}/`),
				),
		);
		expect(uncovered).toEqual([]);
	});

	it("lists every docs/ or scripts/ path init writes as the adopter's own as host-owned, and no other (#5598)", () => {
		const own = initPaths([...MODULES], []).filter((p: string) =>
			/^(docs|scripts)\//.test(p),
		);
		const listed = fs
			.readFileSync(path.join(__dirname, "lib/host-owned-paths.txt"), "utf8")
			.split("\n")
			.filter(Boolean);
		expect(listed.sort()).toEqual(own.sort());
	});

	it("takes a new core-owned entry's paths with no other edit (#1540)", () => {
		const added = { bring: () => [], paths: ["scripts/new-helper.sh"] };
		expect(initPaths([], [added])).toContain("scripts/new-helper.sh");
	});
});
