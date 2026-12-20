// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	changedCode,
	git,
	ME,
	marker,
	OTHER,
	record,
	recordLedgerHeadOf,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("pass markers — the mantahostels#139 change", () => {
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
});
