// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const { f, commitBy, commitUnwritten, owed } = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it.each([
		["a docs-only push", () => commitBy("docs/a.md", "word ".repeat(200))],
		["code below the churn floor", () => commitBy("scripts/mine.ts", code(5))],
		[
			"a neighbour's code, which this session did not write",
			() => {
				commitBy("scripts/mine.ts", code(1));
				commitBy("scripts/theirs.ts", code(PAST_FLOOR), "parallel-session");
			},
		],
		[
			"code written but not committed, which no push carries",
			() => {
				commitBy("scripts/mine.ts", code(1));
				fs.writeFileSync(
					path.join(f.shared, "scripts", "mine.ts"),
					"export const y = 1;\n".repeat(40),
				);
			},
		],
	])("is silent on %s", (_, make) => {
		make();
		expect(owed()).toBeNull();
	});

	it("bills code this session committed with no write-ledger line, and not a neighbour's", () => {
		commitUnwritten("scripts/theirs.ts", "parallel-session");
		expect(owed()).toBeNull();
		commitUnwritten("scripts/mine.ts", ME);
		expect(owed()?.files).toBe("scripts/mine.ts");
	});
});
