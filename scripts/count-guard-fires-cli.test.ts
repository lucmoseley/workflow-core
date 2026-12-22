// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// code-edges loads: ../self-plugin/hooks/hooks.json
// code-edges loads: ../hooks/hooks.json
// code-edges loads: ../.claude/settings.json
// code-edges loads: ./guard-fire-needles.json
import {
	corpus,
	ROOT,
	run,
	setUpFireCorpus,
} from "./lib/count-guard-fires-testkit.ts";

const withCommitDeny = () =>
	fs.writeFileSync(
		path.join(corpus, "s1.jsonl"),
		`${JSON.stringify({
			type: "user",
			uuid: "u1",
			timestamp: "2026-08-17T13:22:14.026Z",
			message: {
				content: [
					{
						type: "tool_result",
						is_error: true,
						content:
							'This commit form sweeps in every dirty tracked file: git commit -am "wip"',
					},
				],
			},
		})}\n`,
	);
const withBranchDenyAndInjection = () => {
	const fragment = "THE SHARED WORKING TREE STAYS ON `main`.";
	fs.writeFileSync(
		path.join(corpus, "s2.jsonl"),
		`${JSON.stringify({
			type: "user",
			uuid: "u1",
			timestamp: "2026-08-07T09:00:00.000Z",
			message: {
				content: [
					{
						type: "tool_result",
						is_error: true,
						content: `This moves the shared working tree off its branch: git checkout x\n\n${fragment}\n`,
					},
				],
			},
		})}\n${JSON.stringify({
			type: "attachment",
			uuid: "a1",
			timestamp: "2026-08-29T09:00:00.000Z",
			attachment: {
				type: "hook_additional_context",
				toolUseID: "toolu_02",
				content: [`${fragment}\n\nNever \`git checkout\` it.`],
			},
		})}\n`,
	);
};

describe("the CLI, run as a command", () => {
	setUpFireCorpus();

	it("refuses a --dir with no path after it, rather than reading the cwd", () => {
		const { err, code } = run(["--dir"]);
		expect(code).toBe(2);
		expect(err).toContain("--dir needs a value");
	});

	it("says an unreadable corpus out loud instead of printing zeroes", () => {
		const { err, code } = run(["--dir", path.join(corpus, "nope")]);
		expect(code).toBe(2);
		expect(err).toContain("Cannot read transcripts in");
	});

	it("reports every keyed guard as never fired against an empty corpus", () => {
		const { out, code } = run(["--dir", corpus]);
		expect(code).toBe(0);
		expect(out).toContain("CORPUS  0 transcripts");
		expect(out).toContain("FIRED (0)");
		expect(out).toContain("guard-dispatch.js");
		expect(out).toContain("may be a guard working by deterrence");
	});

	it("counts a real deny out of a transcript and names its date", () => {
		withCommitDeny();
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
		expect(out).toContain("sweeps-dirty 1");
	});

	it("counts the settings canary's refusal under its own subject (#2473)", () => {
		fs.writeFileSync(
			path.join(corpus, "s1.jsonl"),
			`${JSON.stringify({
				type: "user",
				uuid: "u1",
				timestamp: "2026-10-22T09:00:00.000Z",
				message: {
					content: [
						{
							type: "tool_result",
							is_error: true,
							content:
								'PreToolUse:Bash hook error: ["$CLAUDE_PROJECT_DIR"/scripts/self-plugin-canary.sh]: Refused: the wfc-self self-plugin did not load in this session, so none of workflow-core\'s guards are running here.',
						},
					],
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("1         1  2026-10-22  self-plugin-canary.sh");
		expect(out).toContain("self-plugin-not-loaded 1");
	});

	describe("in an adopter whose hooks come from the plugin", () => {
		let host: string;
		beforeEach(() => {
			host = fs.mkdtempSync(path.join(os.tmpdir(), "guard-fires-host-"));
			fs.mkdirSync(path.join(host, ".claude"));
			fs.writeFileSync(
				path.join(host, ".claude", "settings.json"),
				JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-brand-new.sh',
									},
								],
							},
						],
					},
				}),
			);
		});
		afterEach(() => {
			fs.rmSync(host, { recursive: true, force: true });
		});

		it("counts a hook registered only in hooks.json", () => {
			withCommitDeny();
			const { out, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
		});

		it("reads no core needle as stale, the core-only hooks included, unlike a stale host key (#5999)", () => {
			const { err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).not.toContain(
				`has an entry in ${path.join(ROOT, "scripts", "guard-fire-needles.json")}`,
			);
		});

		it("names the file an unkeyed hook is registered in", () => {
			const { err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).toContain(
				`guard-brand-new.sh is registered in ${path.join(host, ".claude", "settings.json")} with no entry`,
			);
		});

		describe("with a needles file of its own", () => {
			const hostNeedles = () =>
				path.join(host, ".claude", "guard-fire-needles.json");
			const writeHostNeedles = (body: Record<string, unknown>) =>
				fs.writeFileSync(hostNeedles(), JSON.stringify(body));
			const pageRead = {
				needles: [
					{
						id: "page-read",
						kind: "warn",
						text: "agents read the markdown source, never its page",
					},
				],
			};
			beforeEach(() => {
				fs.writeFileSync(
					path.join(host, ".claude", "settings.json"),
					JSON.stringify({
						hooks: {
							PreToolUse: [
								{
									matcher: "Read",
									hooks: [
										{
											command:
												'"$CLAUDE_PROJECT_DIR"/scripts/guard-page-read.sh',
										},
									],
								},
							],
						},
					}),
				);
			});

			it("counts a guard keyed only there, merged with the core's", () => {
				writeHostNeedles({ guards: { "guard-page-read.sh": pageRead } });
				withCommitDeny();
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).not.toContain("guard-page-read.sh is registered");
				const never = out.slice(out.indexOf("NEVER FIRED"));
				expect(never.slice(0, never.indexOf("SILENT BY DESIGN"))).toContain(
					"guard-page-read.sh",
				);
				expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
			});

			it("tells an unkeyed host-only guard to go in the host file", () => {
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).toContain(
					`guard-page-read.sh is registered in ${path.join(host, ".claude", "settings.json")} with no entry in ${hostNeedles()}`,
				);
			});

			it("reports a host key nothing registers as stale", () => {
				writeHostNeedles({
					guards: { "guard-page-read.sh": pageRead, "guard-gone.sh": pageRead },
				});
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).toContain(
					`guard-gone.sh has an entry in ${hostNeedles()} but no hook file here registers it`,
				);
				expect(err).toContain("Remove the entry, or register the hook.");
			});

			it("refuses a key the core already owns, naming it", () => {
				writeHostNeedles({
					guards: {
						"guard-page-read.sh": pageRead,
						"guard-dispatch.js": pageRead,
					},
				});
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("guard-dispatch.js is keyed in both");
				expect(err).toContain("so remove it from the host file");
				expect(out).not.toContain("FIRED");
			});

			it("refuses anything but guards, naming the extra key and saying to remove it, rather than dropping it unread", () => {
				writeHostNeedles({ guards: {}, candidates: {} });
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("carries candidates");
				expect(err).toContain("so remove the rest.");
			});

			it("refuses a guards that is not an object, rather than merging it", () => {
				writeHostNeedles({ guards: ["guard-page-read.sh"] });
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("carries a `guards` that is not an object");
			});

			it("reads an absent host file as no host needles, silently", () => {
				expect(fs.existsSync(hostNeedles())).toBe(false);
				withCommitDeny();
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).not.toContain("guard-fire-needles.json is absent");
				expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
			});
		});

		it("still counts the plugin's hooks where the host has no settings at all", () => {
			fs.rmSync(path.join(host, ".claude", "settings.json"));
			withCommitDeny();
			const { out, err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).toContain(
				`${path.join(host, ".claude", "settings.json")} is absent`,
			);
			expect(out).toContain("guard-dispatch.js");
		});
	});

	it("counts the injected rule as well as the deny, and dates them apart", () => {
		withBranchDenyAndInjection();
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("2026-08-29  guard-dispatch.js");
		expect(out).toContain("branch-move 1 across 1 session(s) (2026-08-07)");
		expect(out).toContain(
			"branch-shared-tree 1 across 1 session(s) (2026-08-29)",
		);
	});

	it("does not count the deny's reprint of the fragment as a second fire", () => {
		withBranchDenyAndInjection();
		const { out } = run(["--dir", corpus]);
		const row = out
			.split("\n")
			.find((l: string) => l.includes("guard-dispatch.js"));
		expect(row).toMatch(/^\s+2\s+1\s+2026-08-29\s+guard-dispatch\.js/);
	});

	it("keys the byNeedle session count by needle, distinct from the guard's own SESSIONS column", () => {
		withBranchDenyAndInjection();
		const fragment = "THE SHARED WORKING TREE STAYS ON `main`.";
		fs.writeFileSync(
			path.join(corpus, "s3.jsonl"),
			`${JSON.stringify({
				type: "attachment",
				uuid: "a2",
				timestamp: "2026-08-30T09:00:00.000Z",
				attachment: {
					type: "hook_additional_context",
					toolUseID: "toolu_03",
					content: [`${fragment}\n\nNever \`git checkout\` it.`],
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus]);
		const row = out
			.split("\n")
			.find((l: string) => l.includes("guard-dispatch.js"));
		expect(row).toMatch(/^\s+3\s+2\s+2026-08-30\s+guard-dispatch\.js/);
		expect(out).toContain("branch-move 1 across 1 session(s) (2026-08-07)");
		expect(out).toContain(
			"branch-shared-tree 2 across 2 session(s) (2026-08-30)",
		);
	});

	it("reproduces mantahostels#2119's '10 fires across 10 sessions' for branch-shared-tree off the report alone", () => {
		const fragment = "THE SHARED WORKING TREE STAYS ON `main`.";
		for (let i = 0; i < 10; i++) {
			fs.writeFileSync(
				path.join(corpus, `ten-${i}.jsonl`),
				`${JSON.stringify({
					type: "attachment",
					uuid: `a-${i}`,
					timestamp: `2026-08-${10 + i}T09:00:00.000Z`,
					attachment: {
						type: "hook_additional_context",
						toolUseID: `toolu-${i}`,
						content: [`${fragment}\n\nNever \`git checkout\` it.`],
					},
				})}\n`,
			);
		}
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("branch-shared-tree 10 across 10 session(s)");
	});

	it("leads the candidate table with the one the registry flags", () => {
		const { out } = run(["--dir", corpus]);
		const first = out.slice(out.indexOf("PROVEN   +CLI")).split("\n")[1];
		expect(first).toContain("C4ii");
	});

	it("emits parseable JSON under --json, carrying the corpus it read", () => {
		withCommitDeny();
		const { out, code } = run(["--dir", corpus, "--json"]);
		expect(code).toBe(0);
		const parsed = JSON.parse(out);
		expect(parsed.corpus).toMatchObject({ dirs: [corpus], transcripts: 1 });
		const dispatch = parsed.guards.find(
			(g: { key: string }) => g.key === "guard-dispatch.js",
		);
		expect(dispatch).toMatchObject({ total: 1, byRoute: { deny: 1 } });
	});

	it("counts mentions separately under --mentions, so the ratio is reproducible", () => {
		fs.writeFileSync(
			path.join(corpus, "s2.jsonl"),
			`${JSON.stringify({
				type: "user",
				uuid: "u2",
				toolUseResult: {
					stdout:
						"return 'This commit form sweeps in every dirty tracked file' + why;",
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus, "--mentions"]);
		expect(out).toContain("MENTIONS");
		expect(out).toContain(
			"guard-dispatch.js  [PreToolUse:Bash|Write|Edit|NotebookEdit|Skill|Read|Glob|ListAgents|Agent|Task, PostToolUse:Bash|Read|Write|Edit|NotebookEdit|WebFetch|WebSearch]  (1 mention(s))",
		);
	});
});
