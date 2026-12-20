// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	declared,
	FIVE_MONTHS_AGO,
	list,
	SEVEN_MONTHS_AGO,
	SIX_MONTHS_AGO,
	stop,
	stopLimbFixture,
	tmp,
	wrote,
} from "./lib/practice-guard-testkit.ts";

describe("the Stop limb", () => {
	const { code, fresh, stale, undated, bad, boundary } = stopLimbFixture();

	describe("refuses once a declaration that is missing or does not hold up", () => {
		it.each([
			["no line", [], "no **Practice:** line"],
			[
				"a line in none of the four forms",
				[declared("done, researched it")],
				"none of the four forms",
			],
			[
				"covered — a note at neither the work tree root nor the plugin",
				[
					declared(
						"covered — docs/practice/prose-editing-and-style.md, 2026-10-01",
					),
				],
				"which does not exist",
			],
			[
				"covered — a note 6 months old or more",
				[declared(`covered — ${stale}, ${SEVEN_MONTHS_AGO}`)],
				"6 months ago or more",
			],
			[
				"covered — a stale work tree note, the plugin's current copy notwithstanding (#5344)",
				[declared(`covered — ${stale}, ${FIVE_MONTHS_AGO}`)],
				"6 months ago or more",
			],
			[
				"covered — a note exactly 6 months old (#2601)",
				[declared(`covered — ${boundary}, ${SIX_MONTHS_AGO}`)],
				"6 months ago or more",
			],
			[
				"covered — a note with no Researched: date",
				[declared(`covered — ${undated}, 2026-10-01`)],
				"no Researched: date",
			],
			[
				"covered — an off-list slug",
				[declared("covered — docs/practice/bash-hooks.md, 2026-10-01")],
				"slug is not a craft",
			],
			[
				"covered — a path that is no note",
				[declared("covered — README.md, 2026-10-01")],
				"no docs/practice/<craft>.md note",
			],
			[
				"ran — a note this session did not write",
				[declared(`ran — ${fresh}`)],
				"this session did not write",
			],
			[
				"skipped — a kind off the exempt list",
				[declared("skipped — small refactor")],
				"no exempt kind",
			],
			[
				"covered — a Researched: date that is no date",
				[declared(`covered — ${bad}, 2026-10-01`)],
				"is no date",
			],
			[
				"skipped — an exempt kind named only in passing",
				[declared("skipped — new feature, not a typo")],
				"no exempt kind",
			],
			[
				"none-fits — an off-list craft",
				[declared("none-fits — nearest bash-hooks")],
				"not a craft on the list",
			],
		])("%s", (_, blocks, says) => {
			const session = [wrote(code()), ...blocks];
			const reason = stop(session);
			expect(reason).toContain(says);
			expect(reason).toContain(list);
			expect(stop(session)).toBeNull();
		});

		it("refuses each session apart", () => {
			expect(stop([wrote(code())])).not.toBeNull();
			expect(stop([wrote(code())], { session: "s2" })).not.toBeNull();
		});

		it("says so on stderr, and refuses only a first stop, where the session id latches nothing (#2656)", () => {
			const odd = {
				session: "../x",
				stderr:
					/^practice-guard: the session id "\.\.\/x" is no plain name, so nothing latches\n$/,
			};
			expect(stop([wrote(code())], odd)).not.toBeNull();
			expect(stop([wrote(code())], { ...odd, active: true })).toBeNull();
		});

		it("says so on stderr, and refuses only a first stop, where the latch cannot be made (#2601)", () => {
			const latches = path.join(tmp, `practice-guard-${os.userInfo().uid}`);
			fs.mkdirSync(latches, { mode: 0o500 });
			const says =
				/^practice-guard: cannot create the latch .*, so nothing latches\n$/;
			expect(stop([wrote(code())], { stderr: says })).not.toBeNull();
			expect(stop([wrote(code())], { stderr: says, active: true })).toBeNull();
		});
	});
});
