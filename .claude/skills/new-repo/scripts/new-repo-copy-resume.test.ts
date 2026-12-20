// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shellQuote } from "../../../../scripts/lib/sh-quote.mts";
import {
	describeCopyFinishSteps,
	newRepoSuite,
	SET_ASIDE_HOOK,
	sandbox,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js --resume after a part-way copy", () => {
	it("moves a linked pre-commit beside itself, and files the reconcile ticket for a CLAUDE.md that was only a link", () => {
		const s = sandbox({
			hooks: false,
			source: "node_modules/\n",
			sourceFiles: {
				"AGENTS.md": null,
				"CLAUDE.md": { link: "docs/tides.md" },
				".husky/pre-commit": { link: "../scripts/hook.sh" },
				"scripts/hook.sh": SET_ASIDE_HOOK,
			},
		});
		const r = s.run();
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain(
			"set aside      done — CLAUDE.md, a link to docs/tides.md, removed, .husky/pre-commit → .husky/pre-commit.local\n",
		);
		expect(fs.readlinkSync(path.join(s.clone, ".husky/pre-commit.local"))).toBe(
			"../scripts/hook.sh",
		);
		expect(r.stdout).toContain("reconcile      done — #2 under #1\n");
		const [, ticket] = s.readState().issues;
		expect(ticket.body).toContain(
			"- the source repo's `CLAUDE.md` was a link to `docs/tides.md`",
		);
		expect(ticket.body).not.toContain("AGENTS.source.md");
	}, 170_000);

	it("prints the self-plugin's once-per-machine setup before the first session, for a copy of a workflow-core checkout (#2440)", () => {
		const s = sandbox({
			hooks: false,
			source: "node_modules/\n",
			sourceFiles: { "self-plugin/hooks/hooks.json": '{"hooks":{}}\n' },
		});
		const r = s.run();
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain(
			`This is a workflow-core checkout. Once per machine, first run:\nclaude plugin marketplace add ${shellQuote(`${s.clone}/self-plugin`)} --scope user\n\nOpen a new terminal tab`,
		);
	}, 170_000);
});

describeCopyFinishSteps();
