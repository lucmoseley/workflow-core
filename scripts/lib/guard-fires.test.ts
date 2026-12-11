// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeHooks } from "./core-hooks.js";
import {
	fireSpans,
	guardKey,
	guardKeys,
	keyOrigins,
	needleIn,
	readTranscriptFiles,
	recordMatches,
	registeredGuards,
	type Subject,
	sessionKeyFor,
	tally,
	transcriptFires,
	transcriptMatches,
	transcriptMentions,
} from "./guard-fires.js";
import { buildDenyRecord } from "./guard-fires-testkit.ts";
import { present } from "./present-testkit.ts";
import { projectScript } from "./shell-expansion-testkit.ts";

const recordFires = (record: unknown, subjects: Subject[]) =>
	transcriptFires(JSON.stringify(record), subjects, "main");

const recordMentions = (record: unknown, subjects: Subject[]) =>
	transcriptMentions(JSON.stringify(record), subjects, "main");

const DENY =
	"docs/doc-map.md is held by session 735db33b (pid 762805), which is still running.";

const SUBJECT = {
	id: "guard:guard-file-claim.sh",
	routes: ["hook", "deny"],
	needles: [
		{ id: "held", text: ["is held by session", "which is still running."] },
	],
};

const denyRecord = (text = DENY, isError = true) =>
	buildDenyRecord(text, isError);

const buildAttachment = (over: Record<string, unknown> = {}) => ({
	type: "attachment",
	uuid: "a1",
	timestamp: "2026-08-23T13:44:53.265Z",
	attachment: {
		type: "hook_success",
		hookName: "PreToolUse:Write",
		toolUseID: "toolu_01",
		hookEvent: "PreToolUse",
		content: "",
		stdout: DENY,
		command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-file-claim.sh',
		...over,
	},
});

describe("guardKey", () => {
	it("strips the wrappers settings.json puts around a node hook", () => {
		expect(
			guardKey(
				'command -v node >/dev/null 2>&1 && node "$CLAUDE_PROJECT_DIR"/scripts/check-ci-status.js --notify || true',
			),
		).toBe("check-ci-status.js --notify");
	});

	it("keeps the argument that distinguishes two registrations of one script", () => {
		expect(
			guardKey('"$CLAUDE_PROJECT_DIR"/scripts/concision-backstop.sh stop'),
		).toBe("concision-backstop.sh stop");
		expect(
			guardKey('"$CLAUDE_PROJECT_DIR"/scripts/concision-backstop.sh start'),
		).toBe("concision-backstop.sh start");
	});

	it("survives a cd in front of a bare scripts/ path", () => {
		expect(
			guardKey(
				'command -v node >/dev/null 2>&1 && cd "$CLAUDE_PROJECT_DIR" && node scripts/check-manual-freshness.js --notify',
			),
		).toBe("check-manual-freshness.js --notify");
	});

	it("keeps two exec-form registrations of one script apart on their args (mantahostels#2106)", () => {
		expect(guardKey(projectScript("concision-backstop.sh"), ["stop"])).toBe(
			"concision-backstop.sh stop",
		);
		expect(guardKey(projectScript("concision-backstop.sh"), ["start"])).toBe(
			"concision-backstop.sh start",
		);
	});

	it("keys an exec-form entry the same as the shell form it replaces", () => {
		expect(guardKey(projectScript("guard-branch.sh"), [])).toBe(
			guardKey('"$CLAUDE_PROJECT_DIR"/scripts/guard-branch.sh'),
		);
	});

	it("finds the script where an interpreter puts it in args", () => {
		expect(
			guardKey("node", [projectScript("check-ci-status.js"), "--notify"]),
		).toBe("check-ci-status.js --notify");
	});

	it("reads a scalar args rather than dropping it (mantahostels#2106)", () => {
		expect(guardKey(projectScript("concision-backstop.sh"), "stop")).toBe(
			"concision-backstop.sh stop",
		);
	});

	it("parses the command as shell text where args is null, as orphan-hooks does (#6679); paired with 'reads a scalar args rather than dropping it (mantahostels#2106)'", () => {
		expect(
			guardKey(
				'"$CLAUDE_PROJECT_DIR"/scripts/concision-backstop.sh stop',
				null,
			),
		).toBe("concision-backstop.sh stop");
	});

	it("keys a hook run through the pinned-guards shim on the entry it runs (#4227)", () => {
		expect(
			guardKey(
				'command -v node >/dev/null 2>&1 || exit 0; node "$CLAUDE_PROJECT_DIR"/scripts/run-pinned-guards.js "$HOME"/.claude/.guard-code.current/scripts/guard-dispatch.js',
			),
		).toBe("guard-dispatch.js");
	});

	it("keeps an escaped blank inside an argument (#6679); paired with 'strips the wrappers settings.json puts around a node hook'", () => {
		expect(
			guardKey(
				'command -v node >/dev/null 2>&1 && node "$CLAUDE_PROJECT_DIR"/scripts/check-ci-status.js my\\ label || true',
			),
		).toBe("check-ci-status.js my label");
	});

	it("is empty for a command naming no script in this repo", () => {
		expect(guardKey('bash "$CLAUDE_PLUGIN_ROOT/hooks/check-config.sh"')).toBe(
			"",
		);
	});
});

describe("registeredGuards", () => {
	const settings = {
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: [{ command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-branch.sh' }],
				},
			],
			PreCompact: [
				{ hooks: [{ command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-new.sh' }] },
			],
		},
	};

	it("reads the event key off the file rather than a closed list", () => {
		expect(
			registeredGuards(settings).map((r: { event: string; key: string }) => [
				r.event,
				r.key,
			]),
		).toEqual([
			["PreToolUse", "guard-branch.sh"],
			["PreCompact", "guard-new.sh"],
		]);
	});

	it("hands each entry's args to the key, so an exec-form pair does not collapse (mantahostels#2106)", () => {
		const execForm = {
			hooks: {
				Stop: [
					{
						hooks: [
							{
								command: projectScript("concision-backstop.sh"),
								args: ["stop"],
							},
						],
					},
				],
				SessionStart: [
					{
						hooks: [
							{
								command: projectScript("concision-backstop.sh"),
								args: ["start"],
							},
						],
					},
				],
			},
		};

		expect(
			registeredGuards(execForm).map((r: { key: string }) => r.key),
		).toEqual(["concision-backstop.sh stop", "concision-backstop.sh start"]);
	});

	it("carries the matcher through, so a report can name what the hook watches", () => {
		expect(registeredGuards(settings)[0].matcher).toBe("Bash");
	});

	it("carries each entry's own `if` through, not just the matcher (mantahostels#2825)", () => {
		const narrowed = {
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{
								command: projectScript("guard-wide-read.js"),
								if: "Bash(*cat *)",
							},
							{
								command: projectScript("guard-wide-read.js"),
								if: "Bash(*sed *)",
							},
						],
					},
				],
			},
		};
		expect(
			registeredGuards(narrowed).map((r: { if?: string }) => r.if),
		).toEqual(["Bash(*cat *)", "Bash(*sed *)"]);
	});
});

describe("mergeHooks and keyOrigins (#940)", () => {
	const buildHook = (script: string) => ({
		matcher: "Bash",
		hooks: [{ command: `"\${CLAUDE_PLUGIN_ROOT}"/scripts/${script}` }],
	});
	const sources: Parameters<typeof keyOrigins>[0] = [
		{
			file: ".claude/settings.json",
			settings: { hooks: { PreToolUse: [buildHook("guard-a.sh")] } },
		},
		{
			file: "hooks/hooks.json",
			settings: {
				hooks: {
					PreToolUse: [buildHook("guard-a.sh"), buildHook("guard-b.sh")],
					Stop: [buildHook("guard-c.sh")],
				},
			},
		},
		{ file: "absent.json", settings: null },
	];

	it("registers a hook that only the plugin's file carries", () => {
		expect(guardKeys(mergeHooks(sources))).toEqual([
			"guard-a.sh",
			"guard-b.sh",
			"guard-c.sh",
		]);
	});

	it("names every file a key is registered in", () => {
		const origins = keyOrigins(sources);
		expect(origins.get("guard-a.sh")).toEqual([
			".claude/settings.json",
			"hooks/hooks.json",
		]);
		expect(origins.get("guard-c.sh")).toEqual(["hooks/hooks.json"]);
	});
});

describe("needleIn", () => {
	it("treats an array as an AND across all its members", () => {
		const held = { text: ["is held by session", "which is still running."] };
		expect(needleIn(DENY, held)).toBe(true);
		expect(
			needleIn(
				"session-arbiter: docs/doc-map.md is held by session 735db33b, which `claude agents --json` still lists as live.",
				held,
			),
		).toBe(false);
	});

	const needle = {
		text: "NEVER MOVE `main` BACKWARDS",
		unless: ["force-pushes"],
	};

	it("matches a span carrying the text and none of the unless literals (#1759)", () => {
		expect(
			needleIn("This resets main.\n\nNEVER MOVE `main` BACKWARDS", needle),
		).toBe(true);
	});

	it("refuses a span carrying any unless literal beside the text", () => {
		expect(
			needleIn(
				"This force-pushes `main`.\n\nNEVER MOVE `main` BACKWARDS",
				needle,
			),
		).toBe(false);
	});

	it("still needs the text where no unless literal is present", () => {
		expect(needleIn("force-pushes nothing", { text: "absent" })).toBe(false);
	});
});

describe("fireSpans — a fire is where the HARNESS wrote the words", () => {
	it("reads a hook attachment's stdout", () => {
		expect(fireSpans(buildAttachment())).toEqual([
			{
				route: "hook",
				text: DENY,
				command: expect.stringContaining("guard-file-claim.sh"),
				toolUseID: "toolu_01",
			},
		]);
	});

	it("tags each span with the call the record named it against — mantahostels#3311", () => {
		const spans = fireSpans({
			type: "user",
			uuid: "u1",
			message: {
				content: [
					{
						type: "tool_result",
						is_error: true,
						tool_use_id: "tu1",
						content: "a",
					},
					{
						type: "tool_result",
						is_error: true,
						tool_use_id: "tu2",
						content: "b",
					},
				],
			},
		});
		expect(spans).toEqual([
			{ route: "deny", text: "a", toolUseID: "tu1" },
			{ route: "deny", text: "b", toolUseID: "tu2" },
		]);
	});

	it("leaves toolUseID off a span the record does not name", () => {
		expect(fireSpans(denyRecord())).toEqual([{ route: "deny", text: DENY }]);
		expect(
			fireSpans({ toolUseResult: { stdout: DENY, stderr: "" } })[0].toolUseID,
		).toBeUndefined();
	});

	it("reads hook_additional_context, whose content is an ARRAY", () => {
		const spans = fireSpans(
			buildAttachment({
				type: "hook_additional_context",
				stdout: undefined,
				content: [DENY],
			}),
		);
		expect(spans.map((s: { text: string }) => s.text)).toEqual([DENY]);
	});

	it("reads a Stop block, whose blockingError is an OBJECT wrapping its own string", () => {
		const spans = fireSpans(
			buildAttachment({
				type: "hook_blocking_error",
				stdout: undefined,
				blockingError: {
					blockingError: DENY,
					command: "scripts/concision-backstop.sh stop",
				},
			}),
		);
		expect(spans.map((s: { text: string }) => s.text)).toContain(DENY);
	});

	it("reads a denied tool call's error result", () => {
		expect(fireSpans(denyRecord())).toEqual([{ route: "deny", text: DENY }]);
	});

	it("does NOT read a tool result that succeeded — that is a session quoting the guard", () => {
		expect(fireSpans(denyRecord(DENY, false))).toEqual([]);
	});

	it("tags a Bash stdout `cli`, so a caller can refuse the contaminated route", () => {
		expect(fireSpans({ toolUseResult: { stdout: DENY, stderr: "" } })).toEqual([
			{ route: "cli", text: DENY },
		]);
	});
});

describe("recordFires — the mention/fire split", () => {
	it("counts the deny", () => {
		expect(recordFires(denyRecord(), [SUBJECT])).toHaveLength(1);
	});

	it("does NOT count a `cat` of the guard's source, on a guard subject", () => {
		const catRecord = {
			type: "user",
			uuid: "u2",
			toolUseResult: {
				stdout: `function denyReason(rel, lock) {\n  return \`\${rel} ${DENY}\`;\n}`,
			},
		};
		expect(recordFires(catRecord, [SUBJECT])).toEqual([]);
	});

	it("does count that same Bash result for a subject that allows the cli route", () => {
		const catRecord = {
			type: "user",
			uuid: "u2",
			toolUseResult: { stdout: DENY },
		};
		const candidate = { id: "cand:C6", needles: SUBJECT.needles };
		expect(recordFires(catRecord, [candidate])).toHaveLength(1);
	});

	describe("a needle that narrows the subject's routes (mantahostels#2118)", () => {
		const fragment = "THE SHARED WORKING TREE STAYS ON `main`.";
		const branch = {
			id: "guard:guard-branch.sh",
			routes: ["hook", "deny"],
			needles: [
				{ id: "branch-move", text: "This moves the shared working tree off" },
				{ id: "branch-shared-tree", routes: ["hook"], text: fragment },
			],
		};
		const denyCarryingFragment = () =>
			denyRecord(
				`This moves the shared working tree off its branch: git checkout x\n\n${fragment}\n`,
			);

		it("does not count the deny that reprints the fragment as an injection too", () => {
			const fires = recordFires(denyCarryingFragment(), [branch]);
			expect(fires.map((f: { needle: string }) => f.needle)).toEqual([
				"branch-move",
			]);
		});

		it("counts the same fragment on the hook route", () => {
			const fires = recordFires(
				buildAttachment({
					stdout: `${fragment}\n\nNever \`git checkout\` it.`,
				}),
				[branch],
			);
			expect(fires.map((f: { needle: string }) => f.needle)).toEqual([
				"branch-shared-tree",
			]);
		});
	});

	it("does NOT count the guard's own words in an assistant turn", () => {
		expect(
			recordFires(
				{
					type: "assistant",
					uuid: "u3",
					message: { content: [{ type: "text", text: DENY }] },
				},
				[SUBJECT],
			),
		).toEqual([]);
	});
});

describe("recordMentions — carries the record's own timestamp for mantahostels#1896's --since", () => {
	it("tags a mention with the record's timestamp", () => {
		const catRecord = {
			type: "user",
			uuid: "u2",
			timestamp: "2026-08-20T10:00:00.000Z",
			toolUseResult: {
				stdout: `function denyReason(rel, lock) {\n  return \`\${rel} ${DENY}\`;\n}`,
			},
		};
		expect(recordMentions(catRecord, [SUBJECT])).toEqual([
			{
				subject: "guard:guard-file-claim.sh",
				needle: "held",
				at: "2026-08-20T10:00:00.000Z",
			},
		]);
	});

	it("tags a mention `at: null` where the record carries no timestamp", () => {
		const catRecord = {
			type: "user",
			uuid: "u2",
			toolUseResult: {
				stdout: `function denyReason(rel, lock) {\n  return \`\${rel} ${DENY}\`;\n}`,
			},
		};
		expect(recordMentions(catRecord, [SUBJECT])[0].at).toBeNull();
	});
});

describe("transcriptMentions", () => {
	it("carries each record's own timestamp through, not the first record's", () => {
		const line = (o: unknown) => JSON.stringify(o);
		const text = [
			line({
				type: "user",
				uuid: "u1",
				timestamp: "2026-08-20T10:00:00.000Z",
				toolUseResult: { stdout: DENY },
			}),
			line({
				type: "user",
				uuid: "u2",
				timestamp: "2026-08-21T10:00:00.000Z",
				toolUseResult: { stdout: DENY },
			}),
		].join("\n");
		const mentions = transcriptMentions(text, [SUBJECT], "main");
		expect(mentions.map((m) => m.at)).toEqual([
			"2026-08-20T10:00:00.000Z",
			"2026-08-21T10:00:00.000Z",
		]);
	});
});

describe("transcriptMatches — the regex route", () => {
	const line = (o: unknown) => JSON.stringify(o);
	const said = (uuid: string, at: string, text: string, sidechain = false) =>
		line({
			type: "user",
			uuid,
			timestamp: at,
			isSidechain: sidechain,
			message: {
				content: [{ type: "tool_result", tool_use_id: "t1", content: text }],
			},
		});
	const At = "2026-08-20T10:00:00.000Z";

	it("gives one hit per matching record, at its own time, against the text as written", () => {
		const text = [
			said("u1", "2026-08-20T10:00:00.000Z", 'lander dropped "q/7"\nretry'),
			said("u2", "2026-08-20T11:00:00.000Z", "nothing here"),
			said(
				"u3",
				"2026-08-21T10:00:00.000Z",
				"lander dropped q/8 twice, lander dropped",
			),
		].join("\n");
		expect(
			transcriptMatches(text, /lander dropped "?q\/\d/, "main", {
				reads: "output",
			}),
		).toEqual([
			{ at: "2026-08-20T10:00:00.000Z" },
			{ at: "2026-08-21T10:00:00.000Z" },
		]);
	});

	it("respects the tier: a main read skips a subagent's inline turn, a subagent read keeps it", () => {
		const text = said("u1", "2026-08-20T10:00:00.000Z", "stall seen", true);
		expect(
			transcriptMatches(text, /stall seen/, "main", { reads: "output" }),
		).toEqual([]);
		expect(
			transcriptMatches(text, /stall seen/, "subagent", { reads: "output" }),
		).toHaveLength(1);
	});

	it("counts a fault where it surfaces: a tool result, a hook's output, a system record", () => {
		const text = [
			said("u1", At, "fatal: BOOM"),
			line({
				type: "user",
				uuid: "u2",
				timestamp: At,
				message: {
					content: [
						{
							type: "tool_result",
							tool_use_id: "t2",
							content: [{ type: "text", text: "BOOM in a part" }],
						},
					],
				},
			}),
			line({
				type: "attachment",
				uuid: "u3",
				timestamp: At,
				attachment: { type: "hook_system_message", content: "BOOM held" },
			}),
			line({ type: "system", uuid: "u4", timestamp: At, content: "BOOM" }),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output" }),
		).toHaveLength(4);
	});

	it("never counts a session quoting the fault: assistant prose, a prompt, a tool call's input", () => {
		const text = [
			line({
				type: "assistant",
				uuid: "a1",
				timestamp: At,
				message: { content: [{ type: "text", text: "the BOOM fault again" }] },
			}),
			line({
				type: "assistant",
				uuid: "a2",
				timestamp: At,
				message: {
					content: [
						{
							type: "tool_use",
							id: "t1",
							name: "Bash",
							input: { command: "gh issue create --title 'Stop BOOM'" },
						},
					],
				},
			}),
			line({
				type: "user",
				uuid: "u1",
				timestamp: At,
				message: { content: [{ type: "text", text: "why BOOM?" }] },
			}),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output" }),
		).toEqual([]);
	});

	it("skips a call whose input also matches `skip`, and never an output record on it (#5777)", () => {
		const call = (uuid: string, command: string) =>
			line({
				type: "assistant",
				uuid,
				timestamp: At,
				message: {
					content: [
						{ type: "tool_use", id: uuid, name: "Bash", input: { command } },
					],
				},
			});
		const text = [
			call("a1", "echo BOOM; node scripts/resolve-ticket.js 7"),
			call("a2", "echo BOOM"),
			said("u1", At, "BOOM in #7"),
		].join("\n");
		const skip = /\.js\s+7\b|#7\b/;
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "call", skip }),
		).toHaveLength(1);
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output", skip }),
		).toHaveLength(1);
	});

	it("tries the pattern on each string with the cut text removed", () => {
		const text = [
			said("u1", At, '{"pattern":"BOOM"}\nquiet'),
			said("u2", At, '{"pattern":"BOOM"}\nBOOM'),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { cut: /^.*"pattern".*$/gm }),
		).toHaveLength(1);
	});

	it("reads no result of a call the spec leaves unread, here or in the records before (#7673)", () => {
		const call = (id: string, command: string) =>
			line({
				type: "assistant",
				uuid: `c-${id}`,
				timestamp: At,
				message: {
					content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
				},
			});
		const result = (id: string) =>
			line({
				type: "user",
				uuid: `r-${id}`,
				timestamp: At,
				message: {
					content: [{ type: "tool_result", tool_use_id: id, content: "BOOM" }],
				},
			});
		const isUnreadCall = (c: { input?: { command?: unknown } }) =>
			c.input?.command === "quiet";
		const text = [
			call("q", "quiet"),
			result("q"),
			call("l", "loud"),
			result("l"),
		];
		expect(
			transcriptMatches(text.join("\n"), /BOOM/, "main", { isUnreadCall }),
		).toHaveLength(1);
		const record = JSON.parse(result("q"));
		const before = [JSON.parse(call("q", "quiet"))];
		expect(recordMatches(record, /BOOM/, { isUnreadCall }, before)).toBe(false);
		expect(recordMatches(record, /BOOM/, { isUnreadCall })).toBe(true);
	});

	const typed = (uuid: string, content: string, extra: object = {}) =>
		line({ type: "user", uuid, timestamp: At, message: { content }, ...extra });

	it("counts the harness's own plain-text user records: Stop hook feedback, a `!` command's output", () => {
		const text = [
			typed("u1", "Stop hook feedback: BOOM refused", { isMeta: true }),
			typed("u2", "<bash-stdout>BOOM</bash-stdout><bash-stderr></bash-stderr>"),
			typed("u3", "<local-command-stdout>BOOM</local-command-stdout>"),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output" }),
		).toHaveLength(3);
	});

	it("never counts a plain-text prompt a person typed, old or new, a `!` command's input or a peer's message", () => {
		const text = [
			typed("u1", "why BOOM?", { origin: { kind: "human" } }),
			typed("u2", "why BOOM again?"),
			typed("u3", "<bash-input>echo BOOM</bash-input>"),
			typed("u4", "<command-name>/BOOM</command-name>"),
			typed("u5", "Another Claude session sent a message: BOOM", {
				isMeta: true,
				origin: { kind: "peer" },
			}),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output" }),
		).toEqual([]);
	});

	it('reads only tool calls\' input under "call": the command a session ran, not its prose or the output', () => {
		const text = [
			line({
				type: "assistant",
				uuid: "a1",
				timestamp: At,
				message: {
					content: [
						{ type: "text", text: "about to BOOM" },
						{
							type: "tool_use",
							id: "t1",
							name: "Bash",
							input: { command: "rm -rf BOOM", description: "x" },
						},
					],
				},
			}),
			said("u1", At, "BOOM printed"),
			line({
				type: "assistant",
				uuid: "a2",
				timestamp: At,
				message: { content: [{ type: "text", text: "BOOM" }] },
			}),
		].join("\n");
		expect(transcriptMatches(text, /BOOM/, "main", { reads: "call" })).toEqual([
			{ at: At },
		]);
		expect(
			transcriptMatches(text, /rm -rf/, "main", { reads: "output" }),
		).toEqual([]);
	});

	it('reads only the named tool\'s calls under "call" with a tool, never a file write carrying the same text', () => {
		const call = (uuid: string, name: string, input: object) =>
			line({
				type: "assistant",
				uuid,
				timestamp: At,
				message: { content: [{ type: "tool_use", id: uuid, name, input }] },
			});
		const text = [
			call("a1", "Bash", { command: "rm -rf BOOM" }),
			call("a2", "Write", { file_path: "x.md", content: "rm -rf BOOM" }),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "call" }),
		).toHaveLength(2);
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "call", tool: "Bash" }),
		).toHaveLength(1);
	});

	it("counts a hook's block once, not again as the attachment its Stop hook feedback was written from (#4796)", () => {
		const block = (uuid: string) =>
			line({
				type: "attachment",
				uuid,
				timestamp: At,
				attachment: {
					type: "hook_blocking_error",
					blockingError: { blockingError: "BOOM refused", command: "x" },
				},
			});
		const text = [
			typed("u1", "Stop hook feedback:\nBOOM refused", { isMeta: true }),
			block("h1"),
			typed("u2", "Stop hook feedback:\nBOOM refused", { isMeta: true }),
			typed("u3", "Stop hook feedback:\nBOOM refused", { isMeta: true }),
			block("h3"),
			block("h4"),
			typed("u5", "Stop hook feedback:\nBOOM refused", { isMeta: true }),
			line({
				type: "attachment",
				uuid: "h5",
				timestamp: At,
				attachment: { type: "hook_additional_context", content: ["BOOM"] },
			}),
		].join("\n");
		expect(
			transcriptMatches(text, /BOOM/, "main", { reads: "output" }),
		).toHaveLength(6);
	});

	it("reads a global pattern from the start of every string, leaving the caller's lastIndex alone", () => {
		const text = [
			said("u1", "2026-08-20T10:00:00.000Z", "x boom"),
			said("u2", "2026-08-20T11:00:00.000Z", "boom"),
		].join("\n");
		const re = /boom/g;
		re.lastIndex = 3;
		expect(
			transcriptMatches(text, re, "main", { reads: "output" }),
		).toHaveLength(2);
		expect(re.lastIndex).toBe(3);
	});
});

describe("transcriptFires", () => {
	const line = (o: unknown) => JSON.stringify(o);

	it("dedupes the two records one warn writes, which share a toolUseID", () => {
		const text = [
			line(buildAttachment()),
			line(
				buildAttachment({
					type: "hook_additional_context",
					stdout: undefined,
					content: [DENY],
				}),
			),
		].join("\n");
		expect(transcriptFires(text, [SUBJECT], "main")).toHaveLength(1);
	});

	it("counts two fires in two different hook calls", () => {
		const text = [
			line(buildAttachment()),
			line(buildAttachment({ toolUseID: "toolu_02" })),
		].join("\n");
		expect(transcriptFires(text, [SUBJECT], "main")).toHaveLength(2);
	});

	it("skips a sidechain record on tier main — a subagent is not this session", () => {
		const text = line({ ...buildAttachment(), isSidechain: true });
		expect(transcriptFires(text, [SUBJECT], "main")).toEqual([]);
	});

	it("reads a sidechain-marked record on tier subagent — it is that subagent's own chain, mantahostels#1779", () => {
		const text = line({ ...buildAttachment(), isSidechain: true });
		expect(transcriptFires(text, [SUBJECT], "subagent")).toHaveLength(1);
	});

	it("skips a half-written final line rather than reporting an empty corpus", () => {
		const text = `${line(denyRecord())}\n{"type":"user","message":{"cont`;
		expect(transcriptFires(text, [SUBJECT], "main")).toHaveLength(1);
	});
});

describe("tally", () => {
	it("keeps the newest timestamp as the last fire", () => {
		const rolled = tally([
			{
				subject: "g",
				needle: "held",
				route: "deny",
				at: "2026-08-01T00:00:00Z",
			},
			{
				subject: "g",
				needle: "held",
				route: "hook",
				at: "2026-08-20T00:00:00Z",
			},
			{
				subject: "g",
				needle: "held",
				route: "deny",
				at: "2026-08-09T00:00:00Z",
			},
		]);
		expect(rolled.get("g")).toMatchObject({
			total: 3,
			last: "2026-08-20T00:00:00Z",
			byRoute: { deny: 2, hook: 1 },
		});
	});

	it("keeps a last fire per needle, not just per subject (mantahostels#2118)", () => {
		const rolled = tally([
			{
				subject: "g",
				needle: "branch-move",
				route: "deny",
				at: "2026-08-07T00:00:00Z",
			},
			{
				subject: "g",
				needle: "branch-shared-tree",
				route: "hook",
				at: "2026-08-29T00:00:00Z",
			},
		]);
		expect(present(rolled.get("g") ?? null).lastByNeedle).toEqual({
			"branch-move": "2026-08-07T00:00:00Z",
			"branch-shared-tree": "2026-08-29T00:00:00Z",
		});
	});

	it("leaves a needle out of lastByNeedle where its only fire is undated", () => {
		const rolled = tally([
			{ subject: "g", needle: "branch-move", route: "deny", at: null },
		]);
		const g = present(rolled.get("g") ?? null);
		expect(g.lastByNeedle).toEqual({});
		expect(g.byNeedle).toEqual({ "branch-move": 1 });
	});
});

describe("readTranscriptFiles", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "transcript-files-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("walks both tiers — a session's own file and its dispatched subagents — mantahostels#1779", () => {
		fs.writeFileSync(path.join(dir, "s1.jsonl"), "{}\n");
		const subDir = path.join(dir, "s1", "subagents");
		fs.mkdirSync(subDir, { recursive: true });
		fs.writeFileSync(path.join(subDir, "agent-a.jsonl"), "{}\n");
		fs.writeFileSync(path.join(subDir, "agent-b.jsonl"), "{}\n");

		const files = present(readTranscriptFiles(dir));
		expect(files).toHaveLength(3);
		expect(files.filter((f) => f.tier === "main")).toHaveLength(1);
		expect(files.filter((f) => f.tier === "subagent")).toHaveLength(2);
	});

	it("tags a top-level .jsonl by path, not by assumption — --dir pointed straight at a subagents/ dir reads subagent, not main — mantahostels#1779", () => {
		const subDir = path.join(dir, "s1", "subagents");
		fs.mkdirSync(subDir, { recursive: true });
		fs.writeFileSync(path.join(subDir, "agent-a.jsonl"), "{}\n");

		const files = readTranscriptFiles(subDir);
		expect(files).toEqual([
			{ file: path.join(subDir, "agent-a.jsonl"), tier: "subagent" },
		]);
	});

	it("skips a session with no subagents/ directory silently — the ordinary case", () => {
		fs.writeFileSync(path.join(dir, "s1.jsonl"), "{}\n");
		fs.mkdirSync(path.join(dir, "s1"));
		expect(readTranscriptFiles(dir)).toEqual([
			{ file: path.join(dir, "s1.jsonl"), tier: "main" },
		]);
	});

	it("surfaces a subagents/ dir that fails to read for a real reason, not just ENOENT — mantahostels#1779", () => {
		fs.writeFileSync(path.join(dir, "s1.jsonl"), "{}\n");
		const subDir = path.join(dir, "s1", "subagents");
		fs.mkdirSync(subDir, { recursive: true });
		fs.chmodSync(subDir, 0o000);
		try {
			const files = readTranscriptFiles(dir);
			expect(files).toContainEqual({ file: subDir, tier: "subagent" });
		} finally {
			fs.chmodSync(subDir, 0o700);
		}
	});
});

describe("sessionKeyFor", () => {
	it("keys a main file on itself — already unique per session", () => {
		expect(sessionKeyFor("/x/s1.jsonl", "main")).toBe("/x/s1.jsonl");
	});

	it("keys every subagent of one session on the SAME parent, not one key per file — mantahostels#1779", () => {
		const a = sessionKeyFor("/x/s1/subagents/agent-a.jsonl", "subagent");
		const b = sessionKeyFor("/x/s1/subagents/agent-b.jsonl", "subagent");
		expect(a).toBe(b);
		expect(a).toBe(path.join("/x", "s1"));
	});
});
