// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { store } from "./arbiter-testkit.ts";
import {
	git,
	hookScript,
	runShowingHooks,
	sb,
	write,
} from "./commit-paths-testkit.ts";

const DOC = "docs/new.md";
const SESSION = "this-session";

beforeEach(() => {
	write("base.txt");
	git("add", "base.txt");
	git("commit", "-qm", "base");
	write(DOC);
	hookScript("pre-commit", 'echo "gate: refused" >&2; exit 1');
});

const commitPaths = (args = ["-m", "new doc", "--", DOC]) => {
	const r = runShowingHooks(args, {
		env: { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION },
	});
	expect(r.stderr).toContain("gate: refused");
	expect(r.status).toBe(3);
	return r;
};

describe("a new file a commit-paths.js call names is recorded as this session's, though a gate refuses it (#7734)", () => {
	it("records one the call intent-adds itself", () => {
		commitPaths();
		expect(git("ls-files", "--", DOC)).toBe(`${DOC}\n`);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it.each([
		{ route: "a commit", args: ["-m", "new doc", "--", DOC] },
		{ route: "--check", args: ["--check", "--", DOC] },
	])("records one intent-added by hand, on $route", ({ args }) => {
		git("add", "-N", DOC);
		commitPaths(args);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it("records one a --patch call creates", () => {
		git("add", "-N", DOC);
		const patch = path.join(sb.dir, "new-doc.patch");
		fs.writeFileSync(patch, git("diff", "--", DOC));
		commitPaths(["-m", "new doc", "--patch", patch]);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it("goes on to the commit where the new file will not record, saying so", () => {
		fs.mkdirSync(store.paths.ledger(SESSION), { recursive: true });
		expect(commitPaths().stderr).toMatch(
			/new files among docs\/new\.md were not recorded as this session's/,
		);
	});
});
