// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import {
	BIG_CODE,
	backstopFixture,
	git,
	ME,
	OTHER,
	PARAGRAPH,
	record,
	recordLedgerHeadOf,
	run,
	storePath,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("attribution — the mantahostels#114 regression", () => {
	describe("code committed with no write-ledger line (#2390)", () => {
		const commitCode = (sid: string) => {
			write("scripts/mine.ts", `${BIG_CODE}\n`);
			git("add", "scripts/mine.ts");
			git("commit", "-qm", "inline-interpreter edit");
			recordLedgerHeadOf(sid);
		};

		it("demands a review for code this session's own commit carries", () => {
			commitCode(ME);

			const reason = run("stop");
			expect(reason).toContain("code-review");
			expect(reason).toContain("scripts/mine.ts");
		});

		it("bills a neighbour's committed code to nobody", () => {
			commitCode(OTHER);

			expect(run("stop")).toBeNull();
		});

		it.skipIf(AS_ROOT)(
			"bills the writes alone where the commit ledger will not read",
			() => {
				commitCode(ME);
				write("docs/mine.md", PARAGRAPH);
				record("docs/mine.md", ME);
				fs.chmodSync(
					storePath((p) => p.commitLedger(ME)),
					0o000,
				);

				const reason = run("stop");
				expect(reason).toContain("docs/mine.md");
				expect(reason).not.toContain("scripts/mine.ts");
			},
		);
	});
});
