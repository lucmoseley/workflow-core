// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	changedCode,
	git,
	ME,
	marker,
	markersDir,
	PARAGRAPH,
	readRecordedBase,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("pass markers — the mantahostels#139 change", () => {
	it("rejects a marker at the session's base= that has tree= and no paths=, naming the missing paths= line", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=0\ntree=${git("write-tree").trim()}\n`,
		);

		const reason = run("stop");
		expect(reason).toContain("code-review");
		expect(reason).toContain("it has a tree= line and no paths= line");
		expect(reason).toContain("names every path its diff named in paths=");
	});

	it("stays silent for a marker at the session's base= with neither tree= nor paths=, a whole-session review", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=0\n`,
		);

		expect(run("stop")).toBeNull();
	});

	it("accepts a marker whose base is older, which reviewed a superset", () => {
		const older = readRecordedBase();
		git("commit", "-q", "--allow-empty", "-m", "empty");
		fs.writeFileSync(
			path.join(markersDir(), `.concision-base-${ME}`),
			`${git("rev-parse", "HEAD").trim()}\n`,
		);
		changedCode();
		marker(`.codereview-pass-${ME}`, `base=${older}\nfindings=1\n`);

		expect(run("stop")).toBeNull();
	});

	it("rejects a marker missing its findings count, or holding a non-number, still naming code-review as owed", () => {
		changedCode();
		marker(`.codereview-pass-${ME}`, `base=${readRecordedBase()}\n`);
		expect(run("stop")).toContain("code-review");

		fs.rmSync(path.join(markersDir(), `.codereview-nagged-${ME}`));
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=some\n`,
		);
		expect(run("stop")).toContain("code-review");
	});

	it("rejects a marker naming a commit this repo does not have", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			"base=0000000000000000000000000000000000000000\nfindings=2\n",
		);

		expect(run("stop")).toContain("code-review");
	});

	it("rejects a branch name, which would resolve to wherever it later moved", () => {
		changedCode();
		marker(`.codereview-pass-${ME}`, "base=main\nfindings=0\n");

		expect(run("stop")).toContain("code-review");
	});

	it("rejects a marker it cannot read at all, still naming code-review as owed", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=1\n`,
		);
		fs.chmodSync(path.join(markersDir(), `.codereview-pass-${ME}`), 0o000);

		expect(run("stop")).toContain("code-review");
	});

	it("applies the same test to the prose marker", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		marker(`.concision-pass-${ME}`, "");
		expect(run("stop")).toContain("concision-pass");

		fs.rmSync(path.join(markersDir(), `.concision-nagged-${ME}`));
		marker(`.concision-pass-${ME}`, `base=${readRecordedBase()}\nfindings=4\n`);
		expect(run("stop")).toBeNull();
	});

	it("rejects the baseline file path the roadmap route compares against, still naming concision-pass as owed", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		marker(
			`.concision-pass-${ME}`,
			"base=.roadmap-baseline-abc.html\nfindings=0\n",
		);

		expect(run("stop")).toContain("concision-pass");
	});
});
