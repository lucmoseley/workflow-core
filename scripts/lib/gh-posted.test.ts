// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gh, ghAsync } from "./gh.js";
import { foldPostedCall } from "./gh-posted.mts";
import { stubGhScript } from "./gh-stub.ts";
import { createIssue } from "./tracking-issue.js";

let home: string;
let core: string;
let log: string;

const FOLDED =
	"see ~/notes.md; run node scripts/lib/resolve-core.js scripts/x.js --now";

const unfolded = () =>
	`see ${home}/notes.md; run node ${core}/scripts/x.js --now`;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "gh-posted-home-"));
	core = path.join(home, ".claude/plugins/cache/wfc/workflow-core/9.9.9");
	fs.mkdirSync(path.join(core, "scripts"), { recursive: true });
	fs.writeFileSync(path.join(core, "scripts/x.js"), "");
	log = path.join(home, "gh.log");
	const stub = stubGhScript(
		home,
		`#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > ${log}\nprintf -- '--stdin--\\n' >> ${log}\nfor a in "$@"; do [ "$a" = - ] && cat >> ${log}; done\nexit 0\n`,
	);
	vi.stubEnv("HOME", home);
	vi.stubEnv("WFC_SCRIPT_ROOT", core);
	vi.stubEnv("WFC_GH", stub.env.WFC_GH);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(home, { recursive: true, force: true });
});

const sent = () => fs.readFileSync(log, "utf8");

const writeBody = () => {
	const file = path.join(home, "body.md");
	fs.writeFileSync(file, unfolded());
	return file;
};

describe("the one fold before gh sees a posted body (#7474)", () => {
	it("folds an inline body, a title and a close comment", () => {
		gh(["issue", "create", "--title", unfolded(), "--body", unfolded()]);
		expect(sent()).toBe(
			`issue\ncreate\n--title\n${FOLDED}\n--body\n${FOLDED}\n--stdin--\n`,
		);
		gh(["issue", "close", "7", `--comment=${unfolded()}`]);
		expect(sent()).toContain(`--comment=${FOLDED}\n`);
	});

	it("folds a body piped in on standard input", () => {
		gh(["issue", "comment", "7", "--body-file", "-"], {
			input: unfolded(),
			stdio: ["pipe", "pipe", "pipe"],
		});
		expect(sent()).toBe(
			`issue\ncomment\n7\n--body-file\n-\n--stdin--\n${FOLDED}`,
		);
	});

	it("folds a body file, piping the folded text in its place, sync or async", async () => {
		const file = writeBody();
		gh(["issue", "edit", "7", "--body-file", file]);
		const want = `issue\nedit\n7\n--body-file\n-\n--stdin--\n${FOLDED}`;
		expect(sent()).toBe(want);
		await ghAsync(["issue", "edit", "7", "--body-file", file]);
		expect(sent()).toBe(want);
		expect(fs.readFileSync(file, "utf8")).toBe(unfolded());
	});

	it("folds an api body field, inline or read from a file", async () => {
		await ghAsync([
			"api",
			"repos/o/r/issues/7/comments",
			"-f",
			`body=${unfolded()}`,
		]);
		expect(sent()).toContain(`-f\nbody=${FOLDED}\n`);
		gh(["api", "repos/o/r/issues", "-F", `body=@${writeBody()}`, "-F", "n=1"]);
		expect(sent()).toBe(
			`api\nrepos/o/r/issues\n-f\nbody=${FOLDED}\n-F\nn=1\n--stdin--\n`,
		);
	});

	it("folds a field a dispatched workflow posts", () => {
		gh(["workflow", "run", "notice.yml", "-f", `message=${unfolded()}`]);
		expect(sent()).toContain(`-f\nmessage=${FOLDED}\n`);
	});

	it("folds what a writer posts: tracking-issue.js's createIssue", () => {
		createIssue({ title: "t", labels: ["l"], body: unfolded() });
		expect(sent()).toContain(`--body\n${FOLDED}\n`);
	});

	it("reads a review's --comment as a switch, folding the body after it", () => {
		const { args } = foldPostedCall(
			["pr", "review", "7", "--comment", "--body", unfolded()],
			{},
		);
		expect(args).toEqual(["pr", "review", "7", "--comment", "--body", FOLDED]);
	});

	it("leaves a read untouched", () => {
		const args = ["issue", "view", "7", "-c", unfolded()];
		expect(foldPostedCall(args, {}).args).toBe(args);
	});
});
