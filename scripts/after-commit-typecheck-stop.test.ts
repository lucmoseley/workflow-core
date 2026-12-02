// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	ONE_RUN_MS,
	RED_LINE,
	SETTLE_MS,
	SID,
	UNTIL_GATE,
} from "./lib/after-commit-testkit.ts";

const OTHER_SID = "99999999-2222-3333-4444-555555555555";
// guess, #6270: long enough to see a guard hold, short against a type-check held on the gate
const HOLD_MS = 1500;

describe("the Stop guard on the after-commit type-check (#6270)", () => {
	it(
		"holds Stop open from the moment the commit returns on the session's own unfinished type-check, then owes the RED it finds (#6270)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `${UNTIL_GATE}; echo "${RED_LINE}"; exit 1`,
			});
			const r = repo.commit({ ext: "js" });
			expect(repo.ledgerFor(SID)).toBe(true);

			const held = repo.stopHeld(SETTLE_MS);
			await repo.started(r.sha);
			repo.open();

			const owed = (await held)?.reason ?? "";
			expect(owed).toContain("after-commit type-check ran RED at");
			expect(owed).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"blocks Stop with a wait command when the type-check outlasts the wait, and owes its RED once it lands (#6270)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `${UNTIL_GATE}; echo "${RED_LINE}"; exit 1`,
			});
			const r = await repo.commitAndStart({ ext: "js" });
			await repo.started(r.sha);
			const pid = repo.readRun()?.pid ?? 0;

			const live = repo.stop(HOLD_MS)?.reason ?? "";
			expect(live).toContain(
				`commit ${r.sha.slice(0, 9)}'s after-commit type-check is still running`,
			);
			expect(live).toContain(`process.kill(${pid},0)`);

			repo.open();
			await repo.finished(r.sha);
			expect(repo.stop()?.reason).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"never holds Stop on another session's type-check (#6270)",
		async () => {
			const repo = buildHookedRepo({
				sid: OTHER_SID,
				typecheck: `${UNTIL_GATE}; exit 1`,
			});
			const r = await repo.commitAndStart({ ext: "js" });
			await repo.started(r.sha);
			expect(repo.ledgerFor(OTHER_SID)).toBe(true);

			expect(repo.stop(HOLD_MS)).toBeNull();
		},
		ONE_RUN_MS,
	);
});
