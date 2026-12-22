// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DISPATCH_ENTRY, MANIFEST_REL } from "./lib/guard-cores.js";
import {
	ACTING_ROW,
	buildImplicitRows,
	hooksWiring,
	IMPLICIT_MANIFEST,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-");

describe("assertion 4 — the hook `if` narrowing (mantahostels#2212, #5541)", () => {
	function wiringWithIf(script: string, ifField?: string): string {
		return JSON.stringify({
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{
								type: "command",
								command: `"$CLAUDE_PROJECT_DIR"/${script}`,
								...(ifField ? { if: ifField } : {}),
							},
						],
					},
				],
			},
		});
	}

	const guard = "scripts/guard-x.sh";
	const other = "scripts/guard-other.sh";
	const rule = "- Rule. **Enforced** (#1): `scripts/guard-x.sh`.";
	const body = "#!/usr/bin/env bash\nexit 0\n";

	const rowFor = (script: string, ifs?: string[]) =>
		buildImplicitRows({
			[script]: { ...ACTING_ROW, ...(ifs ? { IF: ifs } : {}) },
		});

	const undeclared = {
		claude: region(rule),
		files: {
			[guard]: body,
			...rowFor(guard),
			[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
		},
	};

	it("fails a hook narrowed by `if` whose row's `IF` never says so", () => {
		const r = run(build(undeclared));
		expect(r.kinds).toContain("UNDECLARED-IF");
		expect(r.code).toBe(1);
	});

	it("passes once the row's `IF` states that narrowing verbatim", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*git*)"]),
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("UNDECLARED-IF");
		expect(r.kinds).not.toContain("STALE-IF");
		expect(r.kinds).not.toContain("UNWIRED-IF");
	});

	it("fails a row claiming a narrowing the wiring no longer carries", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*git*)"]),
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard),
			},
		});
		const r = run(root);
		expect(r.kinds).toContain("STALE-IF");
		expect(
			r.json.findings.find((f) => f.kind === "STALE-IF")?.detail,
		).toContain("no `if` field at all");
	});

	it("fails a row stating a DIFFERENT narrowing from the wiring's", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*gh*)"]),
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
			},
		});
		expect(run(root).kinds).toEqual(
			expect.arrayContaining(["UNDECLARED-IF", "STALE-IF"]),
		);
	});

	it("reads no comment — a narrowing stated in the script's header declares nothing", () => {
		const root = build({
			...undeclared,
			files: {
				...undeclared.files,
				[guard]:
					"#!/usr/bin/env bash\n# Wired with `if: Bash(*git*)`.\nexit 0\n",
			},
		});
		expect(run(root).kinds).toContain("UNDECLARED-IF");
	});

	it("asks no declaration of a narrowed script that holds no row", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("UNDECLARED-IF");
		expect(r.code).toBe(0);
	});

	it("names every narrowed script in the run's own report, read off the wiring", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
			},
		});
		const r = run(root);
		expect(r.report).toContain(
			"Hook `if` narrowings: 1 wired script(s) or dispatcher core(s) run on a narrowed set.",
		);
		expect(r.json).toMatchObject({
			ifNarrowings: [{ file: guard, values: ["Bash(*git*)"] }],
		});
	});

	it("does not fault a script wired twice, once narrowed and once bare", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*gh*)"]),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										type: "command",
										command: `./${guard}`,
										if: "Bash(*gh*)",
									},
								],
							},
						],
						PostToolUse: [
							{
								matcher: "Bash",
								hooks: [{ type: "command", command: `./${guard}` }],
							},
						],
					},
				}),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("STALE-IF");
		expect(r.kinds).not.toContain("UNDECLARED-IF");
	});

	it("matches a clause whole, however it is spelled", () => {
		const clause = 'Bash(git commit -m "(x)"*)';
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, [clause]),
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, clause),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("UNDECLARED-IF");
		expect(r.kinds).not.toContain("STALE-IF");
	});

	it("files the fault against the manifest, under `wiring:`, naming the script", () => {
		const r = run(build(undeclared));
		expect(
			r.json.findings.find((f) => f.kind === "UNDECLARED-IF"),
		).toMatchObject({
			file: IMPLICIT_MANIFEST,
			rule: `${guard}, wired in ${SELF_PLUGIN_HOOKS}`,
		});
		expect(r.report).toMatch(
			/wiring:\s+scripts\/guard-x\.sh, wired in self-plugin\/hooks\/hooks\.json/,
		);
		expect(r.report).toContain("That row's `IF`");
	});

	it("fails a row stating a narrowing for a script dropped from the wiring entirely (mantahostels#2234)", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*git*)"]),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({ hooks: {} }),
			},
		});
		const r = run(root);
		expect(r.kinds).toContain("UNWIRED-IF");
		expect(r.report).toContain(`UNWIRED-IF  ${IMPLICIT_MANIFEST}:1`);
		const detail = r.json.findings.find((f) => f.kind === "UNWIRED-IF")?.detail;
		expect(detail).toContain("names that script at all");
		expect(detail).toContain("Drop the row's `IF`, or wire the script");
		expect(r.code).toBe(1);
	});

	it("wires an exec-form entry whose script path sits in `args` (mantahostels#2266)", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*git*)"]),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										type: "command",
										command: "node",
										args: [`\${CLAUDE_PROJECT_DIR}/${guard}`],
										if: "Bash(*git*)",
									},
								],
							},
						],
					},
				}),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("UNDECLARED-IF");
		expect(r.kinds).not.toContain("STALE-IF");
		expect(r.kinds).not.toContain("UNWIRED-IF");
	});

	it("still faults an exec-form entry that wires some other script (mantahostels#2266)", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...rowFor(guard, ["Bash(*git*)"]),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										type: "command",
										command: "node",
										args: [`\${CLAUDE_PROJECT_DIR}/${other}`],
									},
								],
							},
						],
					},
				}),
			},
		});
		expect(run(root).kinds).toContain("UNWIRED-IF");
	});

	it("breaks on a row whose `IF` is not an array of clauses", () => {
		const root = build({
			claude: region(rule),
			files: {
				[guard]: body,
				...buildImplicitRows({ [guard]: { ...ACTING_ROW, IF: "Bash(*git*)" } }),
				[SELF_PLUGIN_HOOKS]: wiringWithIf(guard, "Bash(*git*)"),
			},
		});
		const r = run(root);
		expect(r.kinds).not.toContain("UNDECLARED-IF");
		expect(r.code).toBe(2);
	});

	describe("a dispatcher core's manifest row (#3244)", () => {
		const core = "scripts/lib/x.js";

		function dispatched(ifs: unknown) {
			return build({
				claude: region(`- Rule. **Enforced** (#1): \`${DISPATCH_ENTRY}\`.`),
				files: {
					[DISPATCH_ENTRY]: "#!/usr/bin/env node\n",
					[MANIFEST_REL]: JSON.stringify({
						PreToolUse: [
							{
								name: "guard-x",
								core: "x.js",
								tools: "Bash",
								failure: "open",
								...(ifs ? { if: ifs } : {}),
							},
						],
					}),
					[core]: "module.exports = {};\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(DISPATCH_ENTRY),
				},
			});
		}

		it("breaks on a row whose `if` is not an array, rather than judging its characters", () => {
			const r = run(dispatched("Bash(git *)"));
			expect(r.kinds).not.toContain("UNDECLARED-IF");
			expect(r.code).toBe(2);
		});

		it('breaks on a row whose `denyTiming` is not "delayed"', () => {
			const root = dispatched(["Bash(git *)"]);
			const file = path.join(root, MANIFEST_REL);
			const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
			manifest.PreToolUse[0].denyTiming = "late";
			fs.writeFileSync(file, JSON.stringify(manifest));
			expect(run(root).code).toBe(2);
		});

		it("reads a core's narrowing off its row, asking nothing of its source", () => {
			const r = run(dispatched(["Bash(git *)"]));
			expect(r.kinds).not.toContain("UNDECLARED-IF");
			expect(r.kinds).not.toContain("STALE-IF");
			expect(r.kinds).not.toContain("UNWIRED-IF");
			expect(r.code).toBe(0);
			expect(r.json).toMatchObject({
				ifNarrowings: [{ file: core, values: ["Bash(git *)"] }],
			});
		});
	});
});
