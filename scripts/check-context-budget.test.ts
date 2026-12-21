// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPoolFiles } from "./lib/always-loaded-pool.js";
import {
	agent,
	buildPoolText,
	CAP,
	dir,
	gate,
	git,
	INJECTION_CAP,
	injector,
	pool,
	rulesFallbackDirs,
	run,
	SCRIPT,
	SPARE_PATH,
	skill,
	VOICE_PATH,
} from "./lib/context-budget-tree-testkit.ts";
import { PROFILES } from "./lib/fault-profiles.js";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import {
	MIRRORED_FILE,
	MIRRORED_SECTIONS,
} from "./lib/machine-mirrored-rules.js";
import { qualifyCitations } from "./lib/qualify-citations.js";
import { CORE_RULES } from "./lib/rule-text.js";
import { runInProcess } from "./lib/run-in-process.js";
import {
	TEXT_MODULE,
	textModuleSource,
	writeTextModule,
} from "./lib/tracker-text-fixture.ts";

describe("the profile the direction gate reads this envelope through", () => {
	const newFaults = path.resolve(__dirname, "checker-new-faults.js");

	const direction = (staged: unknown, baseline: unknown) => {
		const at = fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-direction-"));
		const write = (name: string, body: unknown) => {
			const abs = path.join(at, name);
			fs.writeFileSync(abs, JSON.stringify(body));
			return abs;
		};
		const r = runInProcess(newFaults, [
			"context-budget",
			write("staged.json", staged),
			write("baseline.json", baseline),
		]);
		fs.rmSync(at, { recursive: true, force: true });
		return { code: r.status ?? -1, out: r.stdout ?? "" };
	};

	const atPool = (over: number) => {
		pool(CAP + over);
		return run("--json").json();
	};

	it("refuses a pool that grew, and passes one that shed", () => {
		const smaller = atPool(500);
		const bigger = atPool(1500);

		expect(direction(bigger, smaller).code).toBe(1);
		expect(direction(smaller, bigger).code).toBe(0);
	});

	it("refuses a growing injection surface the same way", () => {
		const at = (over: number) => {
			pool(CAP - 1000);
			injector(INJECTION_CAP + over);
			return run("--json").json();
		};
		const smaller = at(700);
		const bigger = at(1700);

		expect(direction(bigger, smaller).code).toBe(1);
		expect(direction(smaller, bigger).code).toBe(0);
	});

	it("measures every surface off the envelope, breached or not", () => {
		const { measure, unit } = PROFILES["context-budget"];
		expect(unit).toBe("B");
		if (!measure) throw new Error("the context-budget profile has no measure");

		pool(CAP - 2000);
		const clean = run("--json").json();
		expect(clean.findings ?? []).toEqual([]);
		expect(measure({ surface: "pool" }, "findings", clean)).toBe(clean.total);
		expect(measure({ surface: "injection" }, "findings", clean)).toBe(
			clean.injection.total,
		);
		expect(measure({ surface: "pool-files" }, "admissibility", clean)).toBe(
			clean.admissibility[0].bytes,
		);
	});

	it("never gates on `admissibility`, which is a note the prompt reads", () => {
		const under = (bytes: number) => {
			pool(bytes);
			return run("--json").json();
		};
		const smaller = under(CAP - 2000);
		const bigger = under(CAP - 1000);

		expect(smaller.findings ?? []).toEqual([]);
		expect(direction(bigger, smaller).code).toBe(0);
	});
});

describe("the always-loaded pool", () => {
	it("is OK, with headroom reported, while inside the cap", () => {
		pool(CAP - 1000);
		const r = run("--json");
		expect(r.status).toBe(0);
		expect(r.json().outcome).toBe("OK");
		expect(r.json().total).toBe(CAP - 1000);
		expect(r.json().headroom).toBe(1000);
	});

	it("WARNs but does not gate once over the cap, tagging OVER-POOL and recording the negative headroom", () => {
		pool(CAP + 500);
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		expect(r.json().findings[0].tag).toBe("OVER-POOL");
		expect(r.json().headroom).toBe(-500);
		expect(r.status).toBe(0);
	});

	it("measures a pool this repo does not carry every member of", () => {
		pool(CAP - 1000);
		const absent = fs.statSync(path.join(dir, SPARE_PATH)).size;
		fs.rmSync(path.join(dir, SPARE_PATH));

		const r = run("--json");
		expect(r.status).toBe(0);
		expect(r.json().outcome).toBe("OK");
		expect(r.json().total).toBe(CAP - 1000 - absent);
	});

	it("is BROKEN, not OK, when a pool file is there but will not read", () => {
		pool(CAP - 1000);
		fs.rmSync(path.join(dir, SPARE_PATH));
		fs.symlinkSync(path.basename(SPARE_PATH), path.join(dir, SPARE_PATH));

		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.status).toBe(2);
	});
});

describe("--notify", () => {
	it("says nothing at all while the pool is inside the cap", () => {
		pool(CAP - 1000);
		const r = run("--notify");
		expect(r.stdout.trim()).toBe("");
	});

	it("reports the breach, and still exits 0 so the hook stays alive", () => {
		pool(CAP + 500);
		const r = run("--notify");
		expect(r.stdout).toContain("OVER CAP");
		expect(r.status).toBe(0);
	});

	it("headlines a pool exactly on the cap as AT CAP, not OVER CAP", () => {
		pool(CAP);
		const r = run("--notify");
		expect(r.stdout).toContain("AT CAP");
		expect(r.stdout).toContain("landing exactly on it");
		expect(r.stdout).not.toContain("OVER CAP");
	});
});

describe("skill descriptions", () => {
	it("splits own from vendored on the symlink, as §A's register does", () => {
		pool(CAP - 1000);
		skill("house-thing", "one two three four");
		skill("vendored-thing", "five six", true);
		const d = run("--json").json().descriptions;
		expect(d.ownWords).toBe(4);
		expect(d.vendoredWords).toBe(2);
	});

	it("counts a CRLF skill's description (#7391)", () => {
		pool(CAP - 1000);
		const at = path.join(dir, ".claude", "skills", "crlf-thing");
		fs.mkdirSync(at, { recursive: true });
		fs.writeFileSync(
			path.join(at, "SKILL.md"),
			"---\r\nname: crlf-thing\r\ndescription: one two three\r\n---\r\n\r\n# crlf-thing\r\n",
		);
		expect(run("--json").json().descriptions.ownWords).toBe(3);
	});

	it("counts nothing for a skill the model cannot invoke, own or vendored", () => {
		pool(CAP - 1000);
		skill("house-thing", "one two three four");
		skill("house-dead", "never delivered at all", false, true);
		skill("vendored-thing", "five six", true);
		skill("vendored-dead", "also never delivered", true, true);
		const d = run("--json").json().descriptions;
		expect(d.ownWords).toBe(4);
		expect(d.vendoredWords).toBe(2);
	});

	it("lists vendored paths under the VENDORED heading, not own ones", () => {
		pool(CAP - 1000);
		skill("house-thing", "one two three four");
		skill("vendored-thing", "five six", true);
		const r = run();
		const block = r.stderr.slice(
			r.stderr.indexOf("VENDORED SKILL DESCRIPTIONS"),
		);
		expect(block).toContain(".claude/skills/vendored-thing/SKILL.md");
		expect(block).not.toContain(".claude/skills/house-thing/SKILL.md");
	});

	it("counts a folded block scalar, not its marker", () => {
		pool(CAP - 1000);
		const at = path.join(dir, ".claude", "skills", "folded");
		fs.mkdirSync(at, { recursive: true });
		fs.writeFileSync(
			path.join(at, "SKILL.md"),
			"---\nname: folded\ndescription: >\n  four words are here\n  and three more\nname2: x\n---\n",
		);
		expect(run("--json").json().descriptions.ownWords).toBe(7);
	});

	it("counts a command file's description too", () => {
		pool(CAP - 1000);
		fs.writeFileSync(
			path.join(dir, ".claude", "commands", "thing.md"),
			"---\nname: thing\ndescription: a b c\n---\n",
		);
		expect(run("--json").json().descriptions.ownWords).toBe(3);
	});
});

describe("skillOverrides", () => {
	function settings(overrides: Record<string, string>, raw?: string) {
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			raw ?? JSON.stringify({ skillOverrides: overrides }, null, 2),
		);
	}

	it("charges every description when there is no settings file at all", () => {
		pool(CAP - 1000);
		skill("house-thing", "one two three four");
		expect(run("--json").json().descriptions.ownWords).toBe(4);
	});

	it("charges a description whose entry says on, and one with no entry", () => {
		pool(CAP - 1000);
		skill("explicit-on", "one two three");
		skill("no-entry", "four five");
		settings({ "explicit-on": "on" });
		expect(run("--json").json().descriptions.ownWords).toBe(5);
	});

	it("charges nothing for a name-only own skill", () => {
		pool(CAP - 1000);
		skill("hidden-desc", "one two three four");
		skill("kept", "five six");
		settings({ "hidden-desc": "name-only" });
		const d = run("--json").json().descriptions;
		expect(d.ownWords).toBe(2);
		expect(d.ownBytes).toBe(Buffer.byteLength("five six"));
	});

	it("charges nothing for a name-only VENDORED skill", () => {
		pool(CAP - 1000);
		skill("vendored-thing", "one two three", true);
		settings({ "vendored-thing": "name-only" });
		expect(run("--json").json().descriptions.vendoredWords).toBe(0);
	});

	it.each(["name-only", "user-invocable-only", "off"])(
		"charges nothing under the %s state",
		(state) => {
			pool(CAP - 1000);
			skill("thing", "one two three four");
			settings({ thing: state });
			expect(run("--json").json().descriptions.ownWords).toBe(0);
		},
	);

	describe("a skill or command with no description key", () => {
		const bare = (name: string, body: string) => {
			const at = path.join(dir, ".claude", "skills", name);
			fs.mkdirSync(at, { recursive: true });
			fs.writeFileSync(
				path.join(at, "SKILL.md"),
				`---\nname: ${name}\n---\n${body}`,
			);
		};
		const ownBytes = () => run("--json").json().descriptions.ownBytes;

		it("is charged its body's first line, the heading marker stripped", () => {
			pool(CAP - 1000);
			bare("zhead", "\n\n###   Say   it  \n\nbody\n");
			expect(ownBytes()).toBe(Buffer.byteLength("Say   it"));
		});

		it("keeps a `#` with no space after it", () => {
			pool(CAP - 1000);
			bare("ztag", "#tag line\n");
			expect(ownBytes()).toBe(Buffer.byteLength("#tag line"));
		});

		it("keeps a 100-character line whole and cuts a 101-character one", () => {
			pool(CAP - 1000);
			bare("zlong", `${"b".repeat(101)}\n`);
			expect(ownBytes()).toBe(100);
			bare("zexact", `${"a".repeat(100)}\n`);
			expect(ownBytes()).toBe(200);
		});

		it("charges a command file with no frontmatter its first line", () => {
			pool(CAP - 1000);
			fs.writeFileSync(
				path.join(dir, ".claude", "commands", "zcmd.md"),
				"# Do the thing\n\nbody\n",
			);
			expect(ownBytes()).toBe(Buffer.byteLength("Do the thing"));
		});

		it("is charged nothing under a name-only entry", () => {
			pool(CAP - 1000);
			bare("zhead", "# Say it\n");
			settings({ zhead: "name-only" });
			expect(ownBytes()).toBe(0);
		});
	});

	it("keys a command by its filename without the extension", () => {
		pool(CAP - 1000);
		fs.writeFileSync(
			path.join(dir, ".claude", "commands", "card-close.md"),
			"---\ndescription: a b c\n---\n",
		);
		settings({ "card-close": "name-only" });
		expect(run("--json").json().descriptions.ownWords).toBe(0);
	});

	it("does not let one skill's override silence another's description", () => {
		pool(CAP - 1000);
		skill("alpha", "one two three");
		skill("beta", "four five");
		settings({ alpha: "name-only" });
		expect(run("--json").json().descriptions.ownWords).toBe(2);
	});

	it("keys every real skill by a directory name matching its frontmatter name", () => {
		const skillsDir = path.resolve(__dirname, "..", ".claude", "skills");
		const misnamedLinks = fs.readdirSync(skillsDir).filter((name) => {
			const at = path.join(skillsDir, name);
			return (
				fs.lstatSync(at).isSymbolicLink() &&
				path.basename(fs.readlinkSync(at)) !== name
			);
		});
		expect(misnamedLinks).toEqual([]);
		const skills = spawnSync(
			"git",
			[
				"ls-files",
				"-z",
				".claude/skills/*/SKILL.md",
				".agents/skills/*/SKILL.md",
			],
			{ cwd: path.resolve(__dirname, ".."), encoding: "utf8" },
		)
			.stdout.split("\0")
			.filter(Boolean);
		expect(skills.length).toBeGreaterThan(0);
		const mismatched = skills
			.map((rel) => ({
				name: rel.split("/")[2],
				declared: /^name:[ \t]*(.+)$/m.exec(
					fs.readFileSync(path.resolve(__dirname, "..", rel), "utf8"),
				)?.[1],
			}))
			.filter((s) => s.declared?.trim() !== s.name);
		expect(mismatched).toEqual([]);
	});

	it("is BROKEN, and still says so, when the settings JSON will not parse", () => {
		pool(CAP - 1000);
		skill("thing", "one two three four");
		settings({}, "{ this is not json");
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain(".claude/settings.json");
		const finding = r
			.json()
			.findings.find((f: { tag: string }) => f.tag === "UNPARSEABLE-SETTINGS");
		expect(finding?.severity).toBe("WARN");
		expect(finding?.message).toContain("will not parse");
		expect(run().stderr).toContain("will not parse");
	});

	it("says nothing about parsing when the settings file is simply absent", () => {
		pool(CAP - 1000);
		skill("thing", "one two three four");
		expect(run("--json").stderr).not.toContain("will not parse");
	});

	it("charges every description when skillOverrides is not an object", () => {
		pool(CAP - 1000);
		skill("thing", "one two three four");
		settings({}, JSON.stringify({ skillOverrides: "name-only" }));
		expect(run("--json").json().descriptions.ownWords).toBe(4);
	});
});

describe("what the pool covers", () => {
	it("counts own descriptions inside the pool total, not beside it", () => {
		pool(CAP - 1000);
		skill("house-thing", "abcdefghij");
		expect(run("--json").json().total).toBe(CAP - 1000 + 10);
	});

	it("counts the voice contract twice — the output style and the import (mantahostels#1503)", () => {
		pool(CAP - 1000);
		fs.appendFileSync(path.join(dir, VOICE_PATH), "x".repeat(100));
		const j = run("--json").json();
		expect(j.total).toBe(CAP - 1000 + 200);
		expect(
			j.pool.filter((f: { path: string }) => f.path === VOICE_PATH),
		).toHaveLength(2);
	});

	it("counts the style once when no other pool file imports it (#2034)", () => {
		pool(CAP - 1000);
		fs.writeFileSync(path.join(dir, "CLAUDE.md"), "x".repeat(100));
		const before = run("--json").json().total;
		fs.appendFileSync(path.join(dir, VOICE_PATH), "x".repeat(100));
		const j = run("--json").json();
		expect(j.total).toBe(before + 100);
		expect(
			j.pool.filter((f: { path: string }) => f.path === VOICE_PATH),
		).toHaveLength(1);
	});

	it("counts the style once, undoubled, when overrides.output_style is undeclared (#45)", () => {
		pool(CAP - 1000);
		vi.stubEnv("WFC_OUTPUT_STYLE", "");
		const before = run("--json").json().total;
		fs.appendFileSync(path.join(dir, VOICE_PATH), "x".repeat(100));
		const j = run("--json").json();
		expect(j.total).toBe(before + 100);
		expect(
			j.pool.filter((f: { path: string }) => f.path === VOICE_PATH),
		).toHaveLength(1);
	});

	it("warns when the declared style is not itself an always-loaded file, naming it and offering to add it to alwaysLoaded (#45)", () => {
		pool(CAP - 1000);
		const unpooled = ".claude/output-styles/unpooled.md";
		vi.stubEnv("WFC_OUTPUT_STYLE", unpooled);
		const j = run("--json").json();
		const finding = j.findings.find(
			(f: { tag: string }) => f.tag === "STYLE-NOT-POOLED",
		);
		expect(finding?.severity).toBe("WARN");
		expect(finding?.message).toContain(unpooled);
		expect(finding?.message).toContain(`Add ${unpooled} to alwaysLoaded`);
		expect(
			j.pool.filter((f: { path: string }) => f.path === VOICE_PATH),
		).toHaveLength(1);
	});

	it("leaves vendored descriptions out of the total — the repo cannot delete them", () => {
		pool(CAP - 1000);
		skill("vendored-thing", "abcdefghij", true);
		const j = run("--json").json();
		expect(j.total).toBe(CAP - 1000);
		expect(j.descriptions.vendoredBytes).toBe(10);
	});

	it("counts an agent definition's name and description, never its body", () => {
		pool(CAP - 1000);
		agent("scout", "abcde", "x".repeat(5000));
		const j = run("--json").json();
		expect(j.agents[0].bytes).toBe("scout".length + 5);
		expect(j.total).toBe(CAP - 1000 + 10);
	});

	it("measures agent definitions at zero before the directory exists", () => {
		pool(CAP - 1000);
		const j = run("--json").json();
		expect(j.agents).toEqual([]);
		expect(j.total).toBe(CAP - 1000);
	});
});

describe("files a pool member `@`-imports (#1956)", () => {
	const write = (rel: string, text: string) => {
		fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), text);
	};

	it("counts each imported file, nested ones resolved against their importer", () => {
		pool(CAP - 10_000);
		const line = "\n@AGENTS-FIXTURE.md\n";
		fs.appendFileSync(path.join(dir, "CLAUDE.md"), line);
		write("AGENTS-FIXTURE.md", `${"a".repeat(300)}\n@docs/nested.md\n`);
		write("docs/nested.md", "n".repeat(50));
		const j = run("--json").json();
		const agents = 300 + "\n@docs/nested.md\n".length;
		expect(j.total).toBe(CAP - 10_000 + line.length + agents + 50);
		expect(
			j.pool.find((f: { path: string }) => f.path === "docs/nested.md").note,
		).toBe("imported by AGENTS-FIXTURE.md");
	});

	it("skips imports inside code, prose that names no file, and members already counted", () => {
		pool(CAP - 10_000);
		const text =
			"\n`@code-span.md` and --add-assignee @me\n" +
			"```\n@fenced.md\n```\n" +
			`@${SPARE_PATH}\n@~/home.md\n`;
		fs.appendFileSync(path.join(dir, "CLAUDE.md"), text);
		write("code-span.md", "c".repeat(100));
		write("fenced.md", "f".repeat(100));
		const j = run("--json").json();
		expect(j.total).toBe(CAP - 10_000 + text.length);
		expect(
			j.pool.filter((f: { path: string }) => f.path === SPARE_PATH),
		).toHaveLength(1);
	});
});

describe("an adopter's rendered tracker payload (#1956)", () => {
	function coreInjector(): string {
		fs.mkdirSync(path.join(dir, "core"));
		const text = path.join(dir, "core", "tracker-inject-text.js");
		fs.writeFileSync(text, textModuleSource("You invoked a fixture header."));
		const entry = path.join(dir, "core", "inject-tracker-docs.js");
		fs.writeFileSync(
			entry,
			[
				'const fs = require("node:fs");',
				'const cmd = JSON.parse(fs.readFileSync(0, "utf8")).prompt.slice(1).split(" ")[0];',
				'if (cmd === "triage") process.exit(1);',
				'const host = fs.readFileSync(process.env.CLAUDE_PROJECT_DIR + "/host.txt", "utf8");',
				'process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: cmd + " " + host } }));',
				"",
			].join("\n"),
		);
		fs.rmSync(path.join(dir, TEXT_MODULE));
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "config"));
		vi.stubEnv("WFC_TRACKER_TEXT_FILE", text);
		vi.stubEnv("WFC_INJECTOR_ENTRY", entry);
		return entry;
	}

	it("renders each command against the host, beside the core's union", () => {
		pool(CAP - 1000);
		const script = coreInjector();
		fs.writeFileSync(path.join(dir, "host.txt"), "this host's own text");
		const { injection } = run("--json").json();
		expect(injection.rendered).toEqual({
			script,
			commands: [
				{
					command: "implement",
					chars: "implement this host's own text".length,
				},
				{ command: "triage", chars: null, error: "exit 1" },
			],
		});
		expect(injection.files.at(-1).note).toBe("the core's union, capped there");
	});

	it("headlines none rendered, never a largest of 0, where every command fails", () => {
		pool(CAP - 1000);
		coreInjector();
		expect(run().stderr).toContain("per command — none rendered, uncapped");
	});

	it("renders nothing where the host carries its own text module", () => {
		pool(CAP - 1000);
		expect(run("--json").json().injection.rendered).toBeNull();
	});

	it("renders nothing on an --against run's silent baseline side (#4296)", () => {
		pool(CAP - 1000);
		coreInjector();
		const r = runInProcess(SCRIPT, ["--root", dir, "--json"], {
			env: { ...process.env, WFC_CHECK_SIDE: "baseline" },
		});
		expect(JSON.parse(r.stdout).injection.rendered).toBeNull();
	});
});

describe("the core's union, measured outside the core (#6004)", () => {
	it("reads the same bytes as inside it", () => {
		vi.stubEnv("WFC_RULES_DIR", CORE_RULES);
		pool(CAP - 1000);
		writeTextModule(
			dir,
			fs.readFileSync(
				path.resolve(__dirname, "lib/tracker-inject-text.js"),
				"utf8",
			),
		);
		const headroomFrom = (cwd: string) =>
			JSON.parse(
				runInProcess(SCRIPT, ["--root", dir, "--json"], { cwd }).stdout,
			).injection.headroom;
		expect(headroomFrom(dir)).toBe(headroomFrom(path.resolve(__dirname, "..")));
	});
});

describe("the core's union, priced as it ships (#6052)", () => {
	it("reads the same bytes from the core's source as from the citation-qualified copy an adopter installs, paired with 'is OK with headroom while the injection is inside its own cap'", () => {
		vi.stubEnv("WFC_RULES_DIR", CORE_RULES);
		pool(CAP - 1000);
		const rel = "scripts/lib/tracker-inject-text.js";
		const core = fs.readFileSync(path.resolve(__dirname, "..", rel), "utf8");
		const shipped = qualifyCitations(core, rel);
		expect(shipped).not.toBe(core);
		const headroomOf = (source: string) => {
			writeTextModule(dir, source);
			return run("--json").json().injection.headroom;
		};
		expect(headroomOf(core)).toBe(headroomOf(shipped));
	});
});

describe("the injected tracker docs", () => {
	it("is OK with headroom while the injection is inside its own cap", () => {
		pool(CAP - 1000);
		injector(INJECTION_CAP - 500);
		const j = run("--json").json();
		expect(j.outcome).toBe("OK");
		expect(j.injection.headroom).toBe(500);
	});

	it("WARNs on its own tag, OVER-INJECTION, and never gates, recording the negative headroom", () => {
		pool(CAP - 1000);
		injector(INJECTION_CAP + 700);
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		expect(r.json().findings[0].tag).toBe("OVER-INJECTION");
		expect(r.json().injection.headroom).toBe(-700);
		expect(r.status).toBe(0);
	});

	it("never touches the pool's own headroom", () => {
		pool(CAP - 1000);
		injector(INJECTION_CAP + 700);
		expect(run("--json").json().headroom).toBe(1000);
	});

	describe("each part, at its largest variant", () => {
		const headroomWith = (extra: string) => {
			pool(CAP - 1000);
			injector(INJECTION_CAP - 500, extra);
			return run("--json").json().injection.headroom;
		};

		it("counts the residue index of the command whose index is longest", () => {
			expect(
				headroomWith(
					'INDEX: { implement: [], triage: [] }, trackerIndex: (c) => (c === "triage" ? "y".repeat(400) : "y"),',
				),
			).toBe(100);
		});

		it("counts the longest command's closing steps", () => {
			expect(
				headroomWith(
					'CLOSING_STEPS: { implement: "c".repeat(150), triage: "c".repeat(300) },',
				),
			).toBe(200);
		});

		it("counts the header of the command it is longest for", () => {
			expect(
				headroomWith(
					'header: (c) => HEADER + (c === "triage" ? "t".repeat(120) : ""),',
				),
			).toBe(380);
		});

		it("counts the header's arbiter command as the core spells it, outside the core too (#6004)", () => {
			pool(CAP - 1000);
			injector(INJECTION_CAP - 500, "header: (c, claim) => HEADER + claim,");
			const r = runInProcess(SCRIPT, ["--root", dir, "--json"], { cwd: dir });
			expect(JSON.parse(r.stdout).injection.headroom).toBe(
				500 - "node scripts/session-arbiter.js claim-issue <n>".length,
			);
		});

		it("counts the takes line of every takes-reading command against every other command", () => {
			expect(
				headroomWith(
					'TAKES_READ: ["implement"], takesLine: (issue, other, matched) => [issue, other, matched].join(":"),',
				),
			).toBe(500 - "1:triage:implement".length);
		});

		it("counts the longest standards state, with the glossary sentence", () => {
			expect(
				headroomWith(
					'codeReviewParts: (h) => [h.standardsState === "neither" ? "s".repeat(90) : "s", h.glossary],',
				),
			).toBe(500 - 90 - "GLOSSARY.md".length);
		});

		it("counts each fixed string once", () => {
			expect(
				headroomWith(
					'WAYFINDER_CLAUSES: "w".repeat(60), PRICED_OPTIONS_POINTER: "u".repeat(40),',
				),
			).toBe(400);
		});
	});

	describe("the priced-options pointer (#2039)", () => {
		it("measures the pointer and not the whole shape a host without Core voice gets", () => {
			pool(CAP - 1000);
			injector(
				INJECTION_CAP - 500,
				'PRICED_OPTIONS_POINTER: "p".repeat(150), pricedOptionsWhole: () => "w".repeat(400),',
			);
			expect(run("--json").json().injection.headroom).toBe(350);
		});
	});

	describe("the rule fragments the review strings read", () => {
		const rule = (id: string, text: string) =>
			fs.writeFileSync(
				path.join(dir, "docs", "agents", "rules", `${id}.txt`),
				text,
			);

		it("counts each from the root's store, its trailing newlines dropped", () => {
			vi.stubEnv("WFC_RULES_DIR", path.join(dir, "docs", "agents", "rules"));
			pool(CAP - 1000);
			injector(
				INJECTION_CAP - 500,
				'codeReviewParts: (h) => ["review-dispatch-shape", "review-deviations-read", "review-finding-destination"].map(h.fragment),',
			);
			rule("review-dispatch-shape", `${"d".repeat(100)}\n`);
			rule("review-deviations-read", `${"v".repeat(50)}\n\n`);
			rule("review-finding-destination", "f".repeat(25));
			expect(run("--json").json().injection.headroom).toBe(325);
		});

		it("hands codeReviewParts the plugin reviewer type and a session suffix", () => {
			pool(CAP - 1000);
			injector(
				INJECTION_CAP - 500,
				"codeReviewParts: (h) => [h.reviewType + h.sidSuffix],",
			);
			expect(run("--json").json().injection.headroom).toBe(
				500 - "workflow-core:code-reviewer".length - "-check-co".length,
			);
		});
	});

	it("is BROKEN, naming each, when the module lacks an export the union reads", () => {
		pool(CAP - 1000);
		injector(INJECTION_CAP - 500, "codeReviewParts: undefined, INDEX: null,");
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("INDEX (an object)");
		expect(r.json().summary).toContain("codeReviewParts (a function)");
	});

	it("is BROKEN, never short, when a part's export throws", () => {
		pool(CAP - 1000);
		injector(
			INJECTION_CAP - 500,
			'codeReviewParts: () => { throw new Error("no standards"); },',
		);
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("no standards");
	});

	it("is BROKEN, running nothing, on a module that reaches for require", () => {
		pool(CAP - 1000);
		writeTextModule(
			dir,
			`require("node:fs").writeFileSync(${JSON.stringify(path.join(dir, "ran"))}, "");\n${textModuleSource("x")}`,
		);
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("will not evaluate");
		expect(fs.existsSync(path.join(dir, "ran"))).toBe(false);
	});

	it("reports a breach under --notify, alongside the pool's", () => {
		pool(CAP + 500);
		injector(INJECTION_CAP + 700);
		const r = run("--notify");
		expect(r.stdout).toContain("ALWAYS-LOADED POOL OVER CAP");
		expect(r.stdout).toContain("INJECTED TRACKER DOCS OVER CAP");
		expect(r.status).toBe(0);
	});
});
describe("an adopter's machine-mirrored rules (#5683)", () => {
	const mainRepo = defineTemplate(identityRepoTemplate);
	const headPool =
		CAP + 500 + 1000 + "## Ground truth\n\n\n\n## Machine\n\nlast\n".length;
	const sections = MIRRORED_SECTIONS.map(
		(h) => `## ${h}\n\n${"m".repeat(200)}\n\n`,
	).join("");
	const rules = (own: number) =>
		`## Ground truth\n\n${"g".repeat(own)}\n\n${sections}## Machine\n\nlast\n`;
	const writeRules = (text: string) => {
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		fs.writeFileSync(path.join(dir, MIRRORED_FILE), text);
	};

	beforeEach(() => {
		mainRepo.instantiate(dir);
		vi.stubEnv(
			"WFC_ALWAYS_LOADED",
			[...getPoolFiles(), MIRRORED_FILE].join(","),
		);
		pool(CAP + 500);
		writeRules(
			`## Ground truth\n\n${"g".repeat(1000)}\n\n## Machine\n\nlast\n`,
		);
		git("add", "-A");
		git("commit", "-q", "--no-verify", "-m", "baseline");
	});

	const stageWalk = (own: number) => {
		writeRules(rules(own));
		const claude = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		fs.writeFileSync(
			path.join(dir, "CLAUDE.md"),
			buildPoolText("CLAUDE.md", claude - 100),
		);
		git("add", "-A");
	};

	it("passes an over-cap walk that adds the sections and nets its other growth to zero", () => {
		stageWalk(1100);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("refuses one byte more, quoting a delta that leaves the sections out", () => {
		stageWalk(1101);
		const r = gate();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`HEAD had ${headPool} B, so this commit adds 1 B.`,
		);
	});

	it("prints the sections as their own uncapped row, out of the pool total", () => {
		writeRules(rules(1000));
		const j = run("--json").json();
		expect(j.mirrored.bytes).toBe(Buffer.byteLength(sections));
		expect(j.total).toBe(headPool);
		expect(run().stderr).toContain(
			`MACHINE-MIRRORED RULES — ${Buffer.byteLength(sections)} B of ${MIRRORED_FILE}, outside the pool above. Uncapped.`,
		);
	});

	it("counts those headings whole in any other pool file", () => {
		fs.appendFileSync(path.join(dir, "CLAUDE.md"), `\n${sections}`);
		expect(run("--json").json().total).toBe(
			headPool + 1 + Buffer.byteLength(sections),
		);
	});
});

describe("--against HEAD outside a git repository", () => {
	it("is BROKEN outside a git repository, never an empty baseline", () => {
		pool(CAP + 500);
		const r = gate("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.status).toBe(2);
	});
});

describe("always-enabled plugins", () => {
	const tablePath = ".claude/plugin-context-cost.json";

	function enabled(plugins: Record<string, boolean>) {
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ enabledPlugins: plugins }, null, 2),
		);
	}

	function table(
		plugins: Record<
			string,
			{ tokens: number; measured?: string; uncounted?: string }
		>,
		raw?: string,
	) {
		fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, tablePath),
			raw ?? JSON.stringify({ plugins }, null, 2),
		);
	}

	it("sums the enabled plugins' tokens from the table and names the uncounted ones", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true, "b@m": true });
		table({
			"a@m": { tokens: 22, measured: "2026-09-06" },
			"b@m": {
				tokens: 0,
				measured: "2026-09-06",
				uncounted: "MCP tool schemas",
			},
		});
		const r = run("--json");
		expect(r.json().outcome).toBe("OK");
		expect(r.json().plugins).toMatchObject({
			tokens: 22,
			enabled: 2,
			unpriced: [],
			uncounted: ["b@m"],
		});
		const text = run().stderr;
		expect(text).toContain(
			"ALWAYS-ENABLED PLUGINS — ~22 tok across 2, uncounted: b@m. Uncapped.",
		);
	});

	it("lists a disabled plugin and leaves it out of the sum", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true, "gated@m": false });
		table({ "a@m": { tokens: 22 }, "gated@m": { tokens: 529 } });
		const j = run("--json").json();
		expect(j.plugins.tokens).toBe(22);
		expect(j.plugins.enabled).toBe(1);
		expect(j.plugins.entries).toContainEqual({
			name: "gated@m",
			enabled: false,
			tokens: 529,
		});
		expect(run().stderr).toContain("gated@m  [disabled — listed, not summed]");
	});

	it("WARNs on an enabled plugin with no row, never pricing it at zero, naming the plugin and printing its tokens as ?", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true, "new@m": true });
		table({ "a@m": { tokens: 22 } });
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		const finding = r
			.json()
			.findings.find((f: { tag: string }) => f.tag === "UNPRICED-PLUGIN");
		expect(finding?.severity).toBe("WARN");
		expect(finding?.surface).toBe("plugin:new@m");
		expect(finding?.message).toContain("new@m is enabled");
		expect(r.json().plugins.unpriced).toEqual(["new@m"]);
		expect(r.json().plugins.tokens).toBe(22);
		expect(run().stderr).toMatch(/\?\s+tok\s+new@m/);
	});

	it("prices an enabled wfc-self at the core's hooks-only row with no table row (#2445)", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true, "wfc-self@wfc-self": true });
		table({ "a@m": { tokens: 22 } });
		const j = run("--json").json();
		expect(j.outcome).toBe("OK");
		expect(j.plugins.unpriced).toEqual([]);
		expect(j.plugins.tokens).toBe(22);
		expect(j.plugins.entries).toContainEqual({
			name: "wfc-self@wfc-self",
			enabled: true,
			tokens: 0,
			measured: "2026-10-22",
		});
	});

	it("does not WARN on a disabled plugin with no row", () => {
		pool(CAP - 1000);
		enabled({ "off@m": false });
		table({});
		const r = run("--json");
		expect(r.json().outcome).toBe("OK");
		expect(r.json().findings ?? []).toEqual([]);
	});

	it("WARNs every enabled plugin unpriced when the table is absent", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true });
		const j = run("--json").json();
		expect(j.outcome).toBe("WARN");
		expect(j.plugins.unpriced).toEqual(["a@m"]);
	});

	it("is BROKEN on a table that will not parse, naming the table file", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true });
		table({}, "{ not json");
		const j = run("--json").json();
		expect(j.outcome).toBe("BROKEN");
		expect(j.summary).toContain("plugin-context-cost.json");
	});

	it("is BROKEN on a table that exists but will not read, naming the table file", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true });
		fs.mkdirSync(path.join(dir, tablePath), { recursive: true });
		const j = run("--json").json();
		expect(j.outcome).toBe("BROKEN");
		expect(j.summary).toContain("cannot read .claude/plugin-context-cost.json");
	});

	it("prices nothing and raises nothing with no settings file", () => {
		pool(CAP - 1000);
		table({ "a@m": { tokens: 22 } });
		const j = run("--json").json();
		expect(j.plugins).toMatchObject({ tokens: 0, enabled: 0, entries: [] });
		expect(j.findings ?? []).toEqual([]);
	});

	it("stays silent under --notify while every cap holds", () => {
		pool(CAP - 1000);
		enabled({ "a@m": true });
		table({ "a@m": { tokens: 22 } });
		expect(run("--notify").stdout.trim()).toBe("");
	});
});

describe("the core layer beneath an adopter's own store (#101, #109)", () => {
	function fallbackStore(fragments: Record<string, string>) {
		const at = fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-fallback-"));
		rulesFallbackDirs.push(at);
		for (const [id, body] of Object.entries(fragments))
			fs.writeFileSync(path.join(at, `${id}.txt`), body);
		vi.stubEnv("WFC_RULES_FALLBACK_DIR", at);
	}

	function wireGuard(id: string) {
		fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "scripts", "guard-a.js"),
			`module.exports = () => ({ injectRules: ["${id}"] });\n`,
		);
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({
				hooks: {
					PreToolUse: [
						{
							matcher: "Bash",
							hooks: [
								{
									type: "command",
									command: 'node "$CLAUDE_PROJECT_DIR"/scripts/guard-a.js',
								},
							],
						},
					],
				},
			}),
		);
	}

	it("resolves a core guard's id an adopter root's own store lacks", () => {
		pool(CAP - 1000);
		fallbackStore({ "core-only": "c".repeat(37) });
		wireGuard("core-only");
		const r = run("--json").json();
		expect(r.session.tools.Bash.bytes).toBe(37);
		expect(r.session.tools.Bash.ids).toEqual(["core-only"]);
	});

	it("resolves a fixture id against the pinned store, never the live core one", () => {
		const liveId = fs
			.readdirSync(CORE_RULES)
			.find((f) => f.endsWith(".txt"))
			?.replace(/\.txt$/, "");
		if (!liveId)
			throw new Error(
				"this repo's core rule store has no fragment to collide on",
			);
		const liveBytes = fs.statSync(path.join(CORE_RULES, `${liveId}.txt`)).size;

		pool(CAP - 1000);
		fallbackStore({ [liveId]: "x".repeat(11) });
		wireGuard(liveId);
		const r = run("--json").json();
		expect(r.session.tools.Bash.bytes).toBe(11);
		expect(r.session.tools.Bash.bytes).not.toBe(liveBytes);
	});

	it("is BROKEN, naming the id, where neither the adopter root nor the pinned fallback carries it", () => {
		pool(CAP - 1000);
		fallbackStore({});
		wireGuard("missing-everywhere");
		const r = run("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("missing-everywhere");
	});
});
