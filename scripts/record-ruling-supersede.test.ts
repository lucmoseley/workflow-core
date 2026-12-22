// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { projectSlug } from "./lib/project-slug.js";
import {
	answered,
	buildOld,
	dir,
	RULING,
	readCalls,
	readEntries,
	readLastCommit,
	run,
	seed,
	stubs,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, filingDebt, readOwed } from "./lib/rulings-owed.mts";

describe("superseding and reversing", () => {
	it("refuses to retire a binding entry on a filed ticket's debt alone (#8140)", () => {
		seed([buildOld()]);
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("R1 is a binding ruling");
	});

	it("refuses to retire a binding entry where no owed answer of his backs the write", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"R1 is a binding ruling: only an answered round, owed in this session or linked in --source, or the founder's own message may supersede it. Judge by what he meant, whatever his wording",
		);
	});

	describe("on a message of his that uses no reversal wording", () => {
		const typed = "And let's   reconfigure\nburn mode, please.";
		const Prose = [
			"--statement",
			"Burn mode raises effort one level.",
			"--words",
			"founder-prose",
			"--source",
			"acme/widgets#12",
			"--supersedes",
			"R1",
		];
		const record = (rows: object[]) => {
			const file = path.join(
				stubs,
				"config/projects",
				projectSlug(dir),
				"s1.jsonl",
			);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));
		};
		const queued = {
			type: "attachment",
			attachment: {
				type: "queued_command",
				prompt: typed,
				commandMode: "prompt",
				origin: { kind: "human" },
			},
		};
		const direct = {
			type: "user",
			origin: { kind: "human" },
			message: { role: "user", content: typed },
		};

		it.each([
			["sent on its own", direct],
			["sent while the session was working", queued],
		])("retires the entry when --said quotes a message %s", (_n, row) => {
			vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
			seed([buildOld()]);
			record([row]);
			const r = run([...Prose, "--said", "let's reconfigure burn mode"]);
			expect(r.status, r.stderr).toBe(0);
			expect(readEntries()).toEqual([
				expect.objectContaining({ supersedes: ["R1"] }),
			]);
		});

		it.each([
			["words he never typed", "scrap burn mode", direct],
			[
				"the session's own words",
				"let's reconfigure burn mode",
				{ type: "assistant", message: { role: "assistant", content: typed } },
			],
			["nothing", " ", direct],
		])("refuses when --said quotes %s", (_n, said, row) => {
			seed([buildOld()]);
			record([row]);
			const r = run([...Prose, "--said", said]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("R1 is a binding ruling");
		});

		it("refuses when --said quotes the prompt another session launched this one with", () => {
			seed([buildOld()]);
			record([direct]);
			vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "sdk-cli");
			const r = run([...Prose, "--said", "let's reconfigure burn mode"]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("R1 is a binding ruling");
		});
	});

	it("writes the successor naming the old entry, deletes the old one in the same commit, tells each open citer and files the build", () => {
		seed([buildOld()]);
		fs.writeFileSync(
			path.join(stubs, "citers.json"),
			JSON.stringify([
				{ number: 40, body: "Rulings: R1" },
				{ number: 41, body: "mentions R1 in prose only" },
			]),
		);
		const r = run([
			...answered(),
			"--supersedes",
			"R1",
			"--governs",
			"guides/move.html",
		]);
		expect(r.status).toBe(0);
		expect(readEntries()).toEqual([
			expect.objectContaining({
				id: "R12-1",
				supersedes: ["R1"],
			}),
		]);
		expect(readLastCommit()).toContain(
			"Record R12-1 in the rulings register (#12)",
		);
		const said = readCalls();
		expect(said.filter((c) => c.comment).map((c) => c.comment)).toEqual(["40"]);
		expect(String(said.find((c) => c.comment)?.body)).toContain(
			"cites R1, which is now superseded and deleted from the register. Its successor is R12-1",
		);
		const filed = said.find((c) => c.create);
		expect(filed?.labels).toContain("takes:implement");
		expect(String(filed?.body)).toContain("Rulings: R12-1\n");
		expect(String(filed?.body)).toContain("Paths: guides/move.html");
		expect(readOwed("s1", dir)).toEqual([]);
	});
});
