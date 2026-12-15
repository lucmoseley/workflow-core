// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	git,
	ME,
	markersDir,
	OTHER,
	PARAGRAPH,
	record,
	recordLedgerHeadOf,
	run,
	spawnBackstop,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { DROPPED_PREFIX } from "./lib/landing-refs.js";
import { readRuleText } from "./lib/rule-text.js";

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

	const readRecordedBase = () =>
		fs
			.readFileSync(path.join(markersDir(), `.concision-base-${ME}`), "utf8")
			.trim();

	const marker = (name: string, body: string) => {
		fs.mkdirSync(markersDir(), { recursive: true });
		fs.writeFileSync(path.join(markersDir(), name), body);
	};

	const changedCode = () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);
	};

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

	describe("a marker whose base= is the tip of a dropped branch this session re-lands (#7627)", () => {
		const droppedRef = `refs/remotes/origin/${DROPPED_PREFIX}implement-1-abc123`;
		const reland = ({ refKept = true, tipMine = false } = {}) => {
			const fork = git("rev-parse", "HEAD").trim();
			write("scripts/dropped.ts", `${BIG_CODE}\n`);
			git("add", "scripts/dropped.ts");
			git("commit", "-qm", "the dropped branch's reviewed work");
			if (tipMine) recordLedgerHeadOf(ME);
			const tip = git("rev-parse", "HEAD").trim();
			if (refKept) git("update-ref", droppedRef, tip);
			git("reset", "-q", "--hard", fork);
			git("commit", "-q", "--allow-empty", "-m", "main moves on");
			const start = git("rev-parse", "HEAD").trim();
			marker(`.concision-base-${ME}`, start);
			git("checkout", "-q", "--detach", tip);
			git("merge", "-q", "--no-ff", "-m", "merge main into the drop", start);
			record("scripts/dropped.ts", ME);
			changedCode();
			return tip;
		};

		it("stays silent where paths= names the code this session wrote on top of the tip", () => {
			const tip = reland();
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toBeNull();
		});

		it("fires where no dropped ref names the tip", () => {
			const tip = reland({ refKept: false });
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toContain("not on this session's line of history");
		});

		it("fires where paths= leaves out code this session wrote on top of the tip", () => {
			const tip = reland();
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/dropped.ts\n`,
			);

			expect(run("stop")).toContain("its paths= leaves out scripts/mine.ts");
		});

		it("fires where this session committed code under the tip, which the review never saw", () => {
			const tip = reland({ tipMine: true });
			marker(
				`.codereview-pass-${ME}`,
				`base=${tip}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

			expect(run("stop")).toContain(
				`its base= is the dropped tip ${DROPPED_PREFIX}implement-1-abc123, and it holds code this session committed`,
			);
		});

		it("fires where the marker has no paths=, naming the tip's dropped ref", () => {
			const tip = reland();
			marker(`.codereview-pass-${ME}`, `base=${tip}\nfindings=0\n`);

			const reason = run("stop");
			expect(reason).toContain(
				`its base= is the dropped tip ${DROPPED_PREFIX}implement-1-abc123 and it has no paths= line`,
			);
			expect(reason).toContain(
				`every path this session wrote on top of ${DROPPED_PREFIX}implement-1-abc123`,
			);
			expect(reason).not.toContain("its start point");
		});
	});

	it("stays silent for a marker whose base= is ahead only past a neighbour's commit and whose paths= names the code (#1745)", () => {
		git("commit", "-q", "--allow-empty", "-m", "neighbour");
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\npaths=scripts/mine.ts\n`,
		);

		expect(run("stop")).toBeNull();
	});

	describe("a marker whose base= follows a ledgered commit to a path this session wrote (#3099)", () => {
		const commitLedgered = (sid: string, body: string) => {
			write("scripts/mine.ts", body);
			git("add", "scripts/mine.ts");
			git("commit", "-qm", sid);
			recordLedgerHeadOf(sid);
		};
		const reviewedAtHead = () =>
			marker(
				`.codereview-pass-${ME}`,
				`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

		it("stays silent where the commit is a neighbour's and paths= names the path", () => {
			commitLedgered(OTHER, "export const x = 1;\n");
			changedCode();
			reviewedAtHead();

			expect(run("stop")).toBeNull();
		});

		it("fires where the commit is this session's own, naming the marker's base= as ahead of the session's start point", () => {
			record("scripts/mine.ts", ME);
			commitLedgered(ME, "export const x = 1;\n");
			changedCode();
			reviewedAtHead();

			expect(run("stop")).toContain(
				"its base= is ahead of this session's start point",
			);
		});
	});

	describe("a marker whose base= follows an unledgered commit to a path this session wrote (#3108)", () => {
		const commitMine = (body: string) => {
			write("scripts/mine.ts", body);
			git("add", "scripts/mine.ts");
			git("commit", "-qm", "unledgered");
		};
		const reviewedAtHead = () =>
			marker(
				`.codereview-pass-${ME}`,
				`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\npaths=scripts/mine.ts\n`,
			);

		it("stays silent where its patch matches none of this session's commits and paths= names the path", () => {
			record("scripts/mine.ts", ME);
			commitMine("export const x = 1;\n");
			changedCode();
			reviewedAtHead();

			expect(run("stop")).toBeNull();
		});

		it("fires where it is this session's own commit rebased to a new sha", () => {
			record("scripts/mine.ts", ME);
			commitMine("export const x = 1;\n");
			recordLedgerHeadOf(ME);
			const before = git("rev-parse", "HEAD").trim();
			git("reset", "-q", "--hard", "HEAD~1");
			git("commit", "-q", "--allow-empty", "-m", "neighbour");
			git("cherry-pick", before);
			changedCode();
			reviewedAtHead();

			expect(run("stop")).toContain(
				"its base= is ahead of this session's start point",
			);
		});
	});

	it("rejects a marker whose base= is ahead only past a neighbour's commit and that has no paths=, naming the missing paths= line (#1840)", () => {
		git("commit", "-q", "--allow-empty", "-m", "neighbour");
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${git("rev-parse", "HEAD").trim()}\nfindings=0\n`,
		);

		expect(run("stop")).toContain("it has no paths= line");
	});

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

	it("names a malformed findings= rather than reporting no pass at all", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=2 cuts applied (process-history clause)\n`,
		);

		const reason = run("stop");
		expect(reason).toContain(`.codereview-pass-${ME}`);
		expect(reason).toContain("rejected");
		expect(reason).toContain("not a number");
		expect(reason).toContain("2 cuts applied");
	});

	it("names a malformed base= the same way", () => {
		changedCode();
		marker(`.codereview-pass-${ME}`, "base=main\nfindings=0\n");

		const reason = run("stop");
		expect(reason).toContain("rejected");
		expect(reason).toContain("40-hex");
	});

	it("says nothing about a rejected marker when there is no marker", () => {
		changedCode();

		expect(run("stop")).not.toContain("rejected");
	});

	it("names a rejected prose marker too", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		marker(
			`.concision-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=one\n`,
		);

		const reason = run("stop");
		expect(reason).toContain(`.concision-pass-${ME}`);
		expect(reason).toContain("not a number");
	});

	it("truncates the offending value, which may be a whole paragraph", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=${"x".repeat(500)}\n`,
		);

		const reason = run("stop") ?? "";
		expect(reason).toContain("not a number");
		expect(reason).not.toContain("x".repeat(60));
	});

	it("names the standard tier's order: dispatch, then commit and land (#6220)", () => {
		changedCode();

		expect(run("stop")).toContain(
			`in this order: ${readRuleText("review-order")}`,
		);
	});

	it("tells the session the marker command, with the base to pass", () => {
		changedCode();

		const reason = run("stop");
		expect(reason).toContain(
			`node ${coreFile("scripts/write-review-marker.js")} --base ${readRecordedBase()} --findings `,
		);
	});
});

describe("a review in flight (#6220)", () => {
	const FixedNow = "2026-12-01T12:00:00Z";
	const nowS = () => Math.floor(Date.parse(FixedNow) / 1000);
	const stop = () => run("stop", ME, { WFC_NOW: FixedNow });
	const inFlight = (sid: string, at: number) => {
		fs.mkdirSync(markersDir(), { recursive: true });
		const file = path.join(markersDir(), `.codereview-inflight-${sid}`);
		fs.writeFileSync(file, `${at}\n`);
		return file;
	};
	const latch = () => path.join(markersDir(), `.codereview-nagged-${ME}`);
	const changedCode = () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);
	};

	it("holds off the review nag and leaves its latch unset inside the window", () => {
		changedCode();
		inFlight(ME, nowS() - 29 * 60);
		expect(stop()).toBeNull();
		expect(fs.existsSync(latch())).toBe(false);
	});

	it("leaves the concision nag as it is", () => {
		changedCode();
		write("docs/notes.md", `${PARAGRAPH}\n`);
		record("docs/notes.md", ME);
		inFlight(ME, nowS());
		const reason = stop() ?? "";
		expect(reason).toContain("concision pass");
		expect(reason).not.toContain("without a review");
	});

	it.each([
		["past the 30-minute window", () => inFlight(ME, nowS() - 31 * 60)],
		["stamped after now", () => inFlight(ME, nowS() + 60)],
		["with only another session's record", () => inFlight(OTHER, nowS())],
		[
			"once a pass marker is written after the record",
			() => {
				const file = inFlight(ME, nowS());
				const past = new Date(Date.now() - 60_000);
				fs.utimesSync(file, past, past);
				fs.writeFileSync(
					path.join(markersDir(), `.codereview-pass-${ME}`),
					"base=main\nfindings=1\n",
				);
			},
		],
	])("nags as before %s", (_, make) => {
		changedCode();
		make();
		expect(stop()).toContain("without a review");
		expect(fs.existsSync(latch())).toBe(true);
	});

	it("nags as before on a clock naming no timezone, which two parsers read apart", () => {
		changedCode();
		inFlight(ME, nowS());
		expect(run("stop", ME, { WFC_NOW: "2026-12-01T12:00:00" })).toContain(
			"without a review",
		);
	});
});
