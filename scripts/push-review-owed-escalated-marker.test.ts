// @vitest-environment node

import { describe, expect, it } from "vitest";
import { reviewFixture } from "./lib/push-review-fixture.ts";

const { f, commitBy, writeMarker, declareRls, owed } = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it.each([
		["no tier= line", "", "it has no tier= line"],
		["tier=standard", "tier=standard\nareas=RLS\n", "its tier= is 'standard'"],
		[
			"areas= missing the matched area",
			"tier=escalated\nareas=money\n",
			"its areas= does not name RLS",
		],
	])(
		"rejects a one-line .sql range's marker with %s, quoting why",
		(_, lines, fault) => {
			declareRls();
			commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
			writeMarker(`base=${f.base}\nfindings=2\n${lines}`);
			expect(owed()?.passFault).toContain(fault);
		},
	);

	it.each([
		"tier=escalated\nareas=RLS\n",
		"tier=mission-critical\nareas=money, RLS\n",
	])(
		"is silent on a sensitive range once the marker records an upper tier naming every area: %j",
		(lines) => {
			declareRls();
			commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
			writeMarker(`base=${f.base}\nfindings=2\n${lines}`);
			expect(owed()).toBeNull();
		},
	);
});
