// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ALL_AREAS,
	expectHeld,
	hold,
	holdRepoPerCase,
	mark,
	PLAIN,
	repo,
	SECRET,
	treeOf,
	write,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the declaration it reads", () => {
	const readDeclared = () =>
		JSON.parse(
			fs.readFileSync(path.join(repo, ".claude/workflow-core.json"), "utf8"),
		);

	it("still holds when the working-tree declaration drops the area unstaged", () => {
		write(".claude/workflow-core.json", JSON.stringify({ sensitivePaths: [] }));
		write(SECRET, "new\n");
		expectHeld(hold([SECRET]), { fault: "there is no marker" });
	});

	it("still holds when the working-tree declaration is broken unstaged", () => {
		write(".claude/workflow-core.json", "{ not json");
		write(SECRET, "new\n");
		expectHeld(hold([SECRET]), { fault: "there is no marker" });
	});

	it("holds an area the staged declaration adds", () => {
		write(
			".claude/workflow-core.json",
			JSON.stringify({
				sensitivePaths: [
					...readDeclared().sensitivePaths,
					{ name: "pages", description: "the app", globs: ["app/**"] },
				],
			}),
		);
		write(PLAIN, "new\n");
		expectHeld(hold([PLAIN, ".claude/workflow-core.json"]), {
			areas: "pages",
			fault: "there is no marker",
		});
	});

	const Config = ".claude/workflow-core.json";
	const withMoney = (globs: string[]) =>
		JSON.stringify({
			sensitivePaths: readDeclared().sensitivePaths.map(
				(a: { name: string }) => (a.name === "money" ? { ...a, globs } : a),
			),
		});

	it.each([
		["empties the file", () => write(Config, "{}"), ALL_AREAS],
		[
			"declares none",
			() => write(Config, JSON.stringify({ sensitivePaths: [] })),
			ALL_AREAS,
		],
		["no longer parses", () => write(Config, "{ not json"), ALL_AREAS],
		["is deleted", () => fs.rmSync(path.join(repo, Config)), ALL_AREAS],
		["drops a glob", () => write(Config, withMoney([])), "money"],
		[
			"swaps a glob for another",
			() => write(Config, withMoney(["lib/pricing/x/**"])),
			"money",
		],
		[
			"removes a globless area",
			() =>
				write(
					Config,
					JSON.stringify({
						sensitivePaths: readDeclared().sensitivePaths.filter(
							(a: { name: string }) => a.name !== "rewards",
						),
					}),
				),
			"rewards",
		],
	])(
		"holds a commit whose declaration %s, under what it drops (#3905)",
		(_, edit, areas) => {
			edit();
			const r = hold([Config]);
			expectHeld(r, {
				areas,
				fault: "there is no marker",
				stagedFault: stagedFaultOf(r.stderr),
			});
		},
	);

	const stagedFaultOf = (stderr: string) =>
		/^ {2}The staged \.claude\/workflow-core\.json will not read, and a review would land it broken, so correct it first: (.*)$/m.exec(
			stderr,
		)?.[1] ?? "";

	it("names the fault of a staged declaration that will not parse (#3905)", () => {
		write(Config, "{ not json");
		expect(hold([Config]).stderr).toContain(
			"The staged .claude/workflow-core.json will not read",
		);
	});

	it("clears a narrowing commit on a marker naming what it drops", () => {
		write(Config, withMoney([]));
		mark({
			tier: "escalated",
			areas: "money",
			tree: treeOf(["--", Config]),
			paths: Config,
		});
		expect(hold([Config]).status).toBe(0);
	});

	it("leaves alone a commit that only widens a glob list", () => {
		write(Config, withMoney(["lib/pricing/**", "lib/quotes/**"]));
		expect(hold([Config]).status).toBe(0);
	});

	it("does not take a reordering of the declaration for a narrowing", () => {
		const cfg = readDeclared();
		write(
			Config,
			JSON.stringify({
				...cfg,
				sensitivePaths: [...cfg.sensitivePaths].reverse(),
			}),
		);
		expect(hold([Config]).status).toBe(0);
	});
});
