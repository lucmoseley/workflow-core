// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	changedCode,
	git,
	ME,
	marker,
	markersDir,
	readRecordedBase,
	record,
	run,
	spawnBackstop,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("pass markers — the mantahostels#139 change", () => {
	it("writes nothing to stderr on a nagging Stop with no review marker on disk", () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);
		expect(
			fs.existsSync(path.join(markersDir(), `.codereview-pass-${ME}`)),
		).toBe(false);

		const r = spawnBackstop("stop");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("review tier is owed");
		expect(r.stderr).toBe("");
	});

	it("stays silent for a code change below the churn threshold", () => {
		write("scripts/tiny.ts", "export const x = 1;\n");
		record("scripts/tiny.ts", ME);

		expect(run("stop")).toBeNull();
	});

	it("asks for code review when the review marker is empty", () => {
		changedCode();
		marker(`.codereview-pass-${ME}`, "");

		expect(run("stop")).toContain("code-review");
	});

	it("pins the review axes to the code-reviewer type on opus, backticks intact", () => {
		changedCode();

		const reason = run("stop");
		expect(reason).toContain('`model: "opus"` on every one');
		expect(reason).toContain("`workflow-core:code-reviewer`");
		expect(reason).not.toContain('"fable"');
		expect(reason).toContain("SINGLE message");
	});

	it("stays silent for a marker recording the session's own base", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=3\n`,
		);

		expect(run("stop")).toBeNull();
	});

	it("stays silent for a marker that also carries reviewed=", () => {
		changedCode();
		const head = git("rev-parse", "HEAD").trim();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=3\nreviewed=${head}\n`,
		);

		expect(run("stop")).toBeNull();
	});

	it("fires when the marker reviewed a narrower range than the session changed", () => {
		changedCode();
		git("add", "scripts/mine.ts");
		git("commit", "-q", "-m", "mine");
		marker(
			`.codereview-pass-${ME}`,
			`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\n`,
		);

		expect(run("stop")).toContain("code-review");
	});

	it("fires when the marker's base= is ahead past a sub-floor commit of this session's (#1745)", () => {
		write("scripts/tiny.ts", "export const x = 1;\n");
		record("scripts/tiny.ts", ME);
		git("add", "scripts/tiny.ts");
		git("commit", "-q", "-m", "tiny");
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\n`,
		);

		expect(run("stop")).toContain("code-review");
	});

	it("fires when the marker's base= is off this session's line of history (#1745)", () => {
		changedCode();
		const orphan = git("commit-tree", "HEAD^{tree}", "-m", "orphan").trim();
		marker(`.codereview-pass-${ME}`, `base=${orphan}\nfindings=0\n`);

		expect(run("stop")).toContain("not on this session's line of history");
	});
});
