// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { live } from "./arbiter-testkit.ts";
import {
	buildWritePayload,
	CLAIM_TIER,
	CORE_TEXT,
	docMap,
	fileClaimSandbox,
	firstEnvelope,
	injectedOver,
	PATH_ROWS,
	plainDoc,
	run,
	sb,
} from "./file-claim-testkit.ts";
import { readRuleCap } from "./rule-emission.js";
import { readRuleText } from "./rule-text.js";

// code-edges loads: ../../docs/agents/rules/claim-release.txt
// code-edges loads: ../../docs/agents/rules/manual-sync.txt
// code-edges loads: ../../docs/agents/rules/roadmap-edit.txt

fileClaimSandbox();

describe("it hands over the claim rules before the mistake", () => {
	describe("on a write to a skill file, a CLAUDE.md or an AGENTS.md", () => {
		it.each([
			".claude/skills/x/SKILL.md",
			"CLAUDE.md",
			"AGENTS.md",
			"docs/sub/CLAUDE.md",
			"scripts/templates/adopter/AGENTS.md",
		])("leads the first envelope with the rule on %s", (rel) => {
			const ctx = firstEnvelope(rel);
			expect(ctx.startsWith(readRuleText("writing-for-agents"))).toBe(true);
			expect(ctx).toContain("load the `writing-for-agents` skill before");
		});

		it.each([".agents/skills/x/SKILL.md", "app/CLAUDE.md"])(
			"says the rule alone outside both tiers, once, on %s",
			(rel) => {
				const ctx = firstEnvelope(rel);
				expect(ctx).toBe(readRuleText("writing-for-agents"));
				expect(
					run(buildWritePayload(path.join(sb.repo, rel), { session_id: "a" }))
						.output,
				).toBeNull();
			},
		);

		it.each([
			"docs/roadmap-digest.md",
			".claude/settings.json",
			"scripts/x.js",
		])("stays off on %s", (rel) => {
			expect(firstEnvelope(rel)).not.toContain(
				readRuleText("writing-for-agents"),
			);
		});
	});

	it("says nothing on a path outside both tiers", () => {
		live(sb, "a");
		expect(
			run(
				buildWritePayload(path.join(sb.repo, "app/page.tsx"), {
					session_id: "a",
				}),
			).output,
		).toBeNull();
	});

	it("says nothing on a write to the sanctioned scratch directory", () => {
		live(sb, "a");
		expect(
			run(
				buildWritePayload(path.join(sb.repo, ".claude/tmp/scratch.md"), {
					session_id: "a",
				}),
			).output,
		).toBeNull();
	});

	it("carries the held-file warning ahead of the cluster (#4249)", () => {
		live(sb, "alice");
		run(buildWritePayload(docMap(), { session_id: "alice" }));
		live(sb, "bob");

		const { output } = run(buildWritePayload(docMap(), { session_id: "bob" }));
		expect(output?.permissionDecision).toBeUndefined();
		const said = output?.additionalContext ?? "";
		expect(said).toContain("also held by session");
		expect(said.indexOf("also held by session")).toBeLessThan(
			said.indexOf(readRuleText("claim-bash-route")),
		);
	});

	const cap = readRuleCap();

	const calls = [...CORE_TEXT.matchAll(/injectRules:\s*\[([^\]]*)\]/g)].map(
		(m) => [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1]),
	);

	const orderFor = (
		call:
			| { docs: string | null }
			| "scripts"
			| "scripts-agent-doc"
			| "new-guard",
	) => {
		expect(calls).toHaveLength(4);
		const newGuard = calls.find((ids) => ids.includes("guard-authoring"));
		const scriptsArm = calls.find(
			(ids) =>
				ids.includes("script-self-claim") && !ids.includes("guard-authoring"),
		);
		const docs = calls.find(
			(ids) => ids.includes("file-claim") && !ids.includes("script-self-claim"),
		);
		const pathRules = [
			"doc-authority-class",
			"writing-for-agents",
			...PATH_ROWS.map(([rule]) => rule),
		];
		const chosen =
			typeof call === "object"
				? docs?.filter((id) => id === call.docs || !pathRules.includes(id))
				: {
						scripts: scriptsArm?.filter((id) => id !== "writing-for-agents"),
						"scripts-agent-doc": scriptsArm,
						"new-guard": newGuard,
					}[call];
		if (!chosen)
			throw new Error(`no ${JSON.stringify(call)} injectRules in the core`);
		return chosen;
	};

	const fillEnvelope = (ids: string[]) => {
		let envelope = "";
		const taken: string[] = [];
		for (const id of ids) {
			const candidate = envelope
				? `${envelope}\n\n${readRuleText(id)}`
				: readRuleText(id);
			if (Buffer.byteLength(candidate) > cap) break;
			envelope = candidate;
			taken.push(id);
		}
		return taken;
	};

	const modelPacks = (ids: string[]) => {
		const out: string[][] = [];
		let remaining = [...ids];
		while (remaining.length > 0) {
			const taken = fillEnvelope(remaining);
			if (taken.length === 0)
				throw new Error(`${remaining[0]} cannot fit alone`);
			out.push(taken);
			remaining = remaining.slice(taken.length);
		}
		return out;
	};

	const cluster = [...new Set(calls.flat())];

	const emittedPacks = (
		file: string,
		sessionId: string,
		writes: number,
		tool = "Edit",
	) => {
		const out: (string[] | null)[] = [];
		for (let i = 0; i < writes; i++) {
			const { output } = run(
				buildWritePayload(file, { session_id: sessionId, tool_name: tool }),
			);
			if (output === null) {
				out.push(null);
				continue;
			}
			const ctx = output.additionalContext ?? "";
			out.push(
				cluster
					.filter((id) => ctx.includes(readRuleText(id)))
					.sort(
						(a, b) =>
							ctx.indexOf(readRuleText(a)) - ctx.indexOf(readRuleText(b)),
					),
			);
		}
		return out;
	};

	it("delivers claim-bash-route and file-claim on a deny-tier session's FIRST write", () => {
		const expected = modelPacks(orderFor({ docs: null }));
		expect(expected[0]).toEqual(["claim-bash-route", "file-claim"]);
		live(sb, "a");
		expect(emittedPacks(plainDoc(), "a", expected.length)).toEqual(expected);
	});

	it("still delivers claim-bash-route and file-claim on the FIRST write to a derived doc (#2016)", () => {
		const expected = modelPacks(orderFor({ docs: "doc-authority-class" }));
		expect(expected[0]).toEqual([
			"doc-authority-class",
			"claim-bash-route",
			"file-claim",
		]);
		fs.writeFileSync(
			path.join(sb.repo, "docs/doc-map-classes.json"),
			JSON.stringify({ "docs/digest.md": { class: "derived" } }),
		);
		live(sb, "a");
		expect(
			emittedPacks(path.join(sb.repo, "docs/digest.md"), "a", expected.length),
		).toEqual(expected);
	});

	it.each([
		...PATH_ROWS.map(([rule, rel]) => ({ rule, rel })),
		{ rule: "writing-for-agents", rel: ".claude/skills/x/SKILL.md" },
	])(
		"still delivers claim-bash-route and file-claim on the FIRST write to $rel (mantahostels#2386, #2302)",
		({ rule, rel }) => {
			const expected = modelPacks(orderFor({ docs: rule }));
			expect(expected[0]).toEqual([rule, "claim-bash-route", "file-claim"]);
			live(sb, "a");
			expect(
				emittedPacks(path.join(sb.repo, rel), "a", expected.length),
			).toEqual(expected);
		},
	);

	it("still delivers claim-bash-route on the FIRST write to an adopter template (#2030)", () => {
		const expected = modelPacks(orderFor("scripts-agent-doc"));
		expect(expected[0]).toEqual([
			"writing-for-agents",
			"script-self-claim",
			"claim-bash-route",
			"file-claim",
		]);
		live(sb, "a");
		expect(
			emittedPacks(
				path.join(sb.repo, "scripts/templates/adopter/AGENTS.md"),
				"a",
				expected.length,
			),
		).toEqual(expected);
	});

	it("delivers script-self-claim, claim-bash-route and file-claim on a scripts-tier session's FIRST write", () => {
		const expected = modelPacks(orderFor("scripts"));
		expect(expected[0]).toEqual([
			"script-self-claim",
			"claim-bash-route",
			"file-claim",
		]);
		live(sb, "a");
		expect(
			emittedPacks(
				path.join(sb.repo, "scripts/evidence-audit.py"),
				"a",
				expected.length,
			),
		).toEqual(expected);
	});

	it("leads a NEW guard's first write with guard-authoring (#1011)", () => {
		const expected = modelPacks(orderFor("new-guard"));
		expect(expected[0][0]).toBe("guard-authoring");
		live(sb, "a");
		expect(
			emittedPacks(
				path.join(sb.repo, "scripts/guard-new.sh"),
				"a",
				expected.length,
				"Write",
			),
		).toEqual(expected);
	});

	it("says each rule once per session, however many writes follow", () => {
		live(sb, "a");
		const first = injectedOver(plainDoc(), "a", CLAIM_TIER.length);
		for (const [id] of CLAIM_TIER) expect(first).toContain(readRuleText(id));
		expect(injectedOver(plainDoc(), "a", 3)).toBe("");
	});
});
