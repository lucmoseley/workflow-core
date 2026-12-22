// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gitRepo, live, store } from "./arbiter-testkit.ts";
import { AS_ROOT } from "./as-root-testkit.ts";
import {
	buildWritePayload,
	CLAIM_TIER,
	CORE_TEXT,
	docMap,
	expectAllowNoDeny,
	fileClaimSandbox,
	firstEnvelope,
	injectedOver,
	PATH_ROWS,
	plainDoc,
	run,
	sb,
	standIn,
} from "./file-claim-testkit.ts";
import { readRuleText } from "./rule-text.js";

// code-edges loads: ../../docs/agents/rules/claim-release.txt
// code-edges loads: ../../docs/agents/rules/guard-authoring.txt

fileClaimSandbox();

describe("it hands over the claim rules before the mistake", () => {
	it.each(CLAIM_TIER)(
		"emits %s on a write to the claim tier",
		(id, needles) => {
			live(sb, "a");
			const seen = injectedOver(plainDoc(), "a", CLAIM_TIER.length);
			expect(seen).toContain(readRuleText(id));
			for (const needle of needles) expect(seen).toContain(needle);
		},
	);

	it("emits script-self-claim on a write under scripts/, where it is the only trigger it has", () => {
		live(sb, "a");
		const seen = injectedOver(
			path.join(sb.repo, "scripts/evidence-audit.py"),
			"a",
			5,
		);
		expect(seen).toContain(readRuleText("script-self-claim"));
		expect(seen).toContain("MUST CLAIM FOR ITSELF");
	});

	const toldGuardAuthoring = (file: string, tool: string) => {
		live(sb, "a");
		const r = run(
			buildWritePayload(file, { session_id: "a", tool_name: tool }),
		);
		expectAllowNoDeny(r);
		return (r.output?.additionalContext ?? "").includes(
			"A NEW GUARD OWES NINE SURFACES",
		);
	};

	it.each(["scripts/guard-new.sh", "scripts/guard-new.js"])(
		"points a Write creating %s at the nine surfaces",
		(rel) => {
			expect(toldGuardAuthoring(path.join(sb.repo, rel), "Write")).toBe(true);
		},
	);

	it("points a Write creating an .mts guard at the nine surfaces (#6159)", () => {
		expect(
			toldGuardAuthoring(path.join(sb.repo, "scripts/guard-new.mts"), "Write"),
		).toBe(true);
	});

	it("says it once a session, not at the next new guard", () => {
		expect(
			toldGuardAuthoring(path.join(sb.repo, "scripts/guard-one.sh"), "Write"),
		).toBe(true);
		expect(
			toldGuardAuthoring(path.join(sb.repo, "scripts/guard-two.sh"), "Write"),
		).toBe(false);
	});

	it.each([
		["an Edit of an existing guard", "scripts/guard-old.sh", "Edit", true],
		["a Write over an existing guard", "scripts/guard-old.sh", "Write", true],
		["a Write creating a non-guard script", "scripts/foo.js", "Write", false],
		[
			"a Write creating a guard's library",
			"scripts/lib/guard-x.sh",
			"Write",
			false,
		],
		[
			"a Write creating a guard's test",
			"scripts/guard-x.test.ts",
			"Write",
			false,
		],
		["a Write creating a .js test", "scripts/guard-x.test.js", "Write", false],
		[
			"a Write creating a .spec.js test (#3012)",
			"scripts/guard-x.spec.js",
			"Write",
			false,
		],
		[
			"a Write creating guard-named test support (#6159)",
			"scripts/guard-x-fixture.ts",
			"Write",
			false,
		],
	])("stays off for %s", (_what, rel, tool, exists) => {
		const file = path.join(sb.repo, rel);
		if (exists) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, "#!/usr/bin/env bash\n");
		}
		expect(toldGuardAuthoring(file, tool)).toBe(false);
	});

	it("sets no permissionDecision on the clean branch", () => {
		live(sb, "a");
		const { output } = run(buildWritePayload(plainDoc(), { session_id: "a" }));
		expect(output?.permissionDecision).toBeUndefined();
		expect(output?.additionalContext).toContain(readRuleText("file-claim"));
	});

	it("still speaks when the root carries a trailing slash", () => {
		live(sb, "a");
		const { output } = run(buildWritePayload(plainDoc(), { session_id: "a" }), {
			root: `${sb.repo}/`,
		});
		expect(output?.additionalContext).toContain(readRuleText("file-claim"));
	});

	const readLatchedMarkers = () => {
		const dir = path.join(sb.repo, ".claude", "tmp", "markers");
		if (!fs.existsSync(dir)) return [];
		return fs.readdirSync(dir).filter((f) => f.startsWith(".rule-injected-"));
	};

	it("carries an arbiter NOTICE and the cluster in ONE envelope (mantahostels#2369)", () => {
		live(sb, "a");
		const first = run(buildWritePayload(docMap(), { session_id: "a" })).output;
		expect(first?.permissionDecision).toBeUndefined();
		const said = first?.additionalContext ?? "";
		expect(said).toContain("claims the WHOLE of");
		expect(said).toContain(readRuleText("claim-bash-route"));
		expect(said).toContain(readRuleText("file-claim"));
		expect(said.indexOf("claims the WHOLE of")).toBeLessThan(
			said.indexOf(readRuleText("claim-bash-route")),
		);
		expect(readLatchedMarkers()).toEqual(
			expect.arrayContaining([
				".rule-injected-claim-bash-route-main-a",
				".rule-injected-file-claim-main-a",
			]),
		);
	});

	it.skipIf(AS_ROOT)(
		"rides with a notice carrying no rule content of its own (mantahostels#2369)",
		() => {
			live(sb, "alice");
			run(buildWritePayload(plainDoc(), { session_id: "alice" }));
			fs.chmodSync(store.paths.locksDir(), 0o000);
			live(sb, "bob");
			try {
				const said =
					run(buildWritePayload(plainDoc(), { session_id: "bob" })).output
						?.additionalContext ?? "";
				expect(said).toMatch(/store is unreadable/);
				expect(said).toContain(readRuleText("file-claim"));
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
		},
	);

	it("rides with the dirty-and-unclaimed notice, root or not (mantahostels#2387)", () => {
		gitRepo(sb);
		fs.writeFileSync(plainDoc(), "an edit nobody claims\n");
		live(sb, "alice");
		const first = run(
			buildWritePayload(plainDoc(), { session_id: "alice" }),
		).output;
		expect(first?.permissionDecision).toBeUndefined();
		const said = first?.additionalContext ?? "";
		expect(said).toMatch(/uncommitted changes that no live session claims/);
		expect(said).toContain(readRuleText("claim-bash-route"));
		expect(said.indexOf("uncommitted changes")).toBeLessThan(
			said.indexOf(readRuleText("claim-bash-route")),
		);
		expect(readLatchedMarkers()).toContain(
			".rule-injected-claim-bash-route-main-alice",
		);
	});

	const note = (text: string) =>
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				additionalContext: text,
			},
		});

	it("emits the notice alone, unlatched, where it crowds every rule out", () => {
		live(sb, "a");
		const huge = "N".repeat(3999);
		const r = run(buildWritePayload(plainDoc(), { session_id: "a" }), {
			arbiterCheck: standIn(note(huge)),
		});
		expect(r.output).toEqual({ additionalContext: huge });
		expect(readLatchedMarkers()).toEqual([]);
		const quiet = run(buildWritePayload(plainDoc(), { session_id: "a" }));
		expect(quiet.output?.additionalContext).toContain(
			readRuleText("file-claim"),
		);
		expect(readLatchedMarkers()).not.toEqual([]);
	});

	it.each([
		["outside both tiers", () => path.join(sb.repo, "app/page.tsx"), true],
		["after the arbiter died", () => plainDoc(), false],
	])("still says the note on a write %s", (_what, file, ok) => {
		live(sb, "a");
		const stdout = note("a note");
		const r = run(buildWritePayload(file(), { session_id: "a" }), {
			arbiterCheck: () =>
				ok ? { ok: true, stdout } : { ok: false, why: "exited 3", stdout },
		});
		expect(r.output?.additionalContext).toContain("a note");
	});

	describe("on a hand edit of a derived or generated-only doc", () => {
		const classed = (classes: Record<string, object>) =>
			fs.writeFileSync(
				path.join(sb.repo, "docs/doc-map-classes.json"),
				JSON.stringify(classes),
			);

		it.each([
			["derived", null],
			["generated-only", null],
			["derived", ""],
			["derived", "  "],
		])(
			"leads the first envelope with the rule on a %s doc, qualifier %j",
			(cls, classQualifier) => {
				classed({ "docs/digest.md": { class: cls, classQualifier } });
				const ctx = firstEnvelope("docs/digest.md");
				expect(ctx.startsWith(readRuleText("doc-authority-class"))).toBe(true);
				expect(ctx).toContain("Edit its source and re-run its generator");
			},
		);

		it.each([
			[
				"a source-of-truth doc",
				{ "docs/digest.md": { class: "source-of-truth" } },
			],
			[
				"a derived doc whose qualifier leaves part of it hand-edited",
				{ "docs/digest.md": { class: "derived", classQualifier: "blocks" } },
			],
			[
				"a doc the register does not list",
				{ "docs/other.md": { class: "derived" } },
			],
		])("stays off on %s", (_what, classes) => {
			classed(classes);
			const ctx = firstEnvelope("docs/digest.md");
			expect(ctx).not.toContain(readRuleText("doc-authority-class"));
			expect(ctx).toContain(readRuleText("claim-bash-route"));
		});

		it("stays off, and logs why, on a register that is not JSON", () => {
			fs.writeFileSync(path.join(sb.repo, "docs/doc-map-classes.json"), "{");
			live(sb, "a");
			const r = run(
				buildWritePayload(path.join(sb.repo, "docs/digest.md"), {
					session_id: "a",
				}),
			);
			expect(r.output?.additionalContext).not.toContain(
				readRuleText("doc-authority-class"),
			);
			expect(r.logs).toHaveLength(1);
			expect(r.logs[0]).toMatch(
				/^could not read .*doc-map-classes\.json — authority class of docs\/digest\.md unchecked: .*JSON/,
			);
		});

		it("stays off, and logs nothing, in a host with no register", () => {
			fs.rmSync(path.join(sb.repo, "docs/doc-map-classes.json"), {
				force: true,
			});
			live(sb, "a");
			const r = run(
				buildWritePayload(path.join(sb.repo, "docs/digest.md"), {
					session_id: "a",
				}),
			);
			expect(r.output?.additionalContext).not.toContain(
				readRuleText("doc-authority-class"),
			);
			expect(r.logs).toEqual([]);
		});
	});

	describe.each([
		{
			rule: "roadmap-edit",
			rel: "docs/reference-roadmap.html",
			lead: "THIS FILE IS THE ROADMAP: route every edit",
		},
		{
			rule: "manual-sync",
			rel: "docs/operating-manual.md",
			lead: "THIS FILE IS THE OPERATING MANUAL: write",
		},
	])("on a write to $rel", ({ rule, rel, lead }) => {
		it("leads the first envelope with the rule", () => {
			const ctx = firstEnvelope(rel);
			expect(ctx.startsWith(readRuleText(rule))).toBe(true);
			expect(ctx).toContain(lead);
		});

		it("stays off on any other doc", () => {
			const ctx = firstEnvelope("docs/roadmap-digest.md");
			expect(ctx).not.toContain(readRuleText(rule));
			expect(ctx).toContain(readRuleText("claim-bash-route"));
		});
	});

	it.each(
		PATH_ROWS.flatMap(([rule, rel, ...gates]) =>
			gates.map((shut) => ({
				rule,
				rel,
				modules: gates.filter((m) => m !== shut),
			})),
		),
	)(
		"keeps $rule off where its module gate is shut, modules $modules (#2233, #2301, #2302)",
		({
			rule,
			rel,
			modules,
		}: {
			rule: string;
			rel: string;
			modules: string[];
		}) => {
			vi.stubEnv("WFC_MODULES", modules.join(","));
			const ctx = firstEnvelope(rel);
			expect(ctx).not.toContain(readRuleText(rule));
			expect(ctx).toContain(readRuleText("claim-bash-route"));
		},
	);

	it("spells every path row's gate where lib/rule-emission.js reads it", () => {
		for (const [rule, rel, ...gates] of PATH_ROWS) {
			expect(CORE_TEXT).toContain(`rel === "${rel}" ? [] : ["${rule}"]`);
			for (const module of gates)
				expect(CORE_TEXT).toMatch(
					new RegExp(
						`^\\t*\\.\\.\\.ruleModule\\(ctx, "${module}", \\["${rule}"\\]\\),$`,
						"m",
					),
				);
		}
	});
});
