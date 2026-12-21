// @vitest-environment node

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CHUNK,
	EXIT,
	paths,
	record,
	toolCall,
	toolResult,
	turnEnd,
	watchLog,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("reading the agent's own log (#5421)", () => {
	beforeEach(() => writeFileSync(paths.artefact, CHUNK));

	it.each([
		["an unanswered tool call", toolCall],
		["a tool result no assistant record follows", toolCall + toolResult],
	])(
		"never stalls an unchanging artefact while the log ends on %s, reaching the ceiling",
		async (_name, text) => {
			writeFileSync(paths.log, text);
			const r = await watchLog();
			expect(r.status).toBe(EXIT.CEILING);
			expect(r.stderr).toContain(
				`reading the agent log ${paths.log}, DONE once it reads stopped`,
			);
		},
		15_000,
	);

	const handback = record({
		type: "assistant",
		message: {
			content: [
				{ type: "tool_use", id: "h1", name: "SubagentHandback", input: {} },
			],
			stop_reason: "tool_use",
		},
	});
	const handbackResult = record({
		type: "user",
		message: { content: [{ type: "tool_result", tool_use_id: "h1" }] },
	});

	it.each([
		[
			"a turn with no tool call",
			() => writeFileSync(paths.log, toolCall + toolResult + turnEnd),
		],
		[
			"a SubagentHandback result",
			() =>
				writeFileSync(
					paths.log,
					toolCall + toolResult + handback + handbackResult,
				),
		],
		[
			"a tool result, its meta file marking it finished",
			() => {
				writeFileSync(paths.log, toolCall + toolResult);
				writeFileSync(
					join(paths.root, "agent-a1.meta.json"),
					'{"finished":true}',
				);
			},
		],
	])(
		"ends DONE at the start, never STALLED, on a log ending on %s (#5496)",
		async (_name, write) => {
			write();
			const r = await watchLog();
			expect(r.status).toBe(EXIT.DONE);
			expect(r.stdout).toMatch(
				new RegExp(
					`^DONE ${paths.artefact} size=10 last-growth=none — the agent has stopped; read its report`,
				),
			);
		},
		15_000,
	);

	it("never ends DONE or STALLED on an agent paused on background work of its own, reaching the ceiling (#5554)", async () => {
		const bashCall = record({
			type: "assistant",
			isSidechain: true,
			message: {
				content: [
					{
						type: "tool_use",
						id: "t1",
						name: "Bash",
						input: { command: "npm test", run_in_background: true },
					},
				],
				stop_reason: "tool_use",
			},
		});
		const launched = record({
			type: "user",
			isSidechain: true,
			message: {
				content: [
					{
						type: "tool_result",
						tool_use_id: "t1",
						content: "Command running in background with ID: b1.",
					},
				],
			},
		});
		writeFileSync(paths.log, bashCall + launched + turnEnd);
		writeFileSync(join(paths.root, "agent-a1.meta.json"), '{"finished":true}');
		const r = await watchLog();
		expect(r.status).toBe(EXIT.CEILING);
		expect(
			r.stderr.match(/paused on background work of its own/g),
		).toHaveLength(1);
	}, 15_000);
});
