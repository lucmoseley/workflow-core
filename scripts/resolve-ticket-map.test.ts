// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	COMMENT,
	DECISION,
	MAP,
	resolveTicketSandbox,
} from "./lib/resolve-ticket-testkit.ts";

const {
	state,
	put,
	read,
	setUp,
	run,
	readCalls,

	posted,
	claimed,
	readActs,
	readMapLines,
	untouched,
} = resolveTicketSandbox();

describe("the map append", () => {
	it("exits 1 naming the map when it has no Decisions so far section, writing nothing", () => {
		setUp({ map: "## Something else\n\nbody\n" });
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("map #528 has no '## Decisions so far'");
		untouched();
	});

	it("exits 1 when a neighbour's Decisions line vanishes during the append, quoting the lost line and keeping its own", () => {
		setUp();
		put("clobber", "## Decisions so far\n\n## Not yet specified\n\nfog\n");
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("- #530 — neighbour's line");
		expect(readMapLines()).toEqual(["- #534 — one call resolves"]);
	});
});

describe("the gated issues a close names (#6539)", () => {
	const Gate =
		"**Gated until:** 2999-12-06 — only the republish to both fixed links is left";

	const putOpen = () =>
		put("open.json", [
			{ number: 385, title: "Widen two reference pages", body: `x\n${Gate}\n` },
			{ number: 400, title: "Never named", body: `x\n${Gate}\n` },
		]);

	it("prints the gated sibling its parent's body names, with its gate line, and not one left unnamed", () => {
		setUp({
			parentLabels: ["kind:spec"],
			map: "The pages' layout is #385's.\n",
		});
		putOpen();
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("GATES TO RE-JUDGE — #534's close names 1");
		expect(r.stdout).toContain("#385  Widen two reference pages");
		expect(r.stdout).toContain(Gate);
		expect(r.stdout).not.toContain("#400");
	});

	it("prints no gate a wayfinder:map parent's body names, whose list names most of its children (#7473)", () => {
		setUp({ map: `${MAP}\nThe pages' layout is #385's.\n` });
		putOpen();
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("GATES TO RE-JUDGE");
		expect(r.stdout).not.toContain("#385");
	});

	it("prints the gated issue its resolution comment names", () => {
		setUp({ parentLabels: null });
		putOpen();
		const r = run([], COMMENT.replace("Done.", "Done; overtakes #385."));
		expect(r.stdout).toContain("#385  Widen two reference pages");
	});

	it("warns and still closes where the open issues cannot be read", () => {
		setUp({ parentLabels: ["kind:spec"], map: "#385\n" });
		put("open-fail", "");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"#534 is closed, but the open gated issues it names were not read",
		);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("a re-run after a partial failure", () => {
	it("posts no second comment when the close failed, and finishes the close", () => {
		setUp();
		put("close-fails", "");
		const first = run(DECISION);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("Re-run to finish");
		expect(posted()).toBe(1);
		expect(claimed()).toBe(true);
		expect(readActs()).toEqual([]);

		fs.rmSync(state("close-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("not posted again");
		expect(posted()).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readMapLines()).toHaveLength(1);
	});

	it("retries no close on a closed issue and adds no second map line", () => {
		setUp();
		put("edit-fails", "");
		expect(run(DECISION).status).toBe(1);
		expect(readMapLines()).toEqual([]);

		fs.rmSync(state("edit-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("already closed");
		expect(readMapLines()).toHaveLength(1);

		const third = run(DECISION);
		expect(third.status).toBe(0);
		expect(posted()).toBe(1);
		expect(readCalls().filter((c) => c.startsWith("issue close"))).toHaveLength(
			1,
		);
		expect(readMapLines()).toHaveLength(1);
		expect(readActs()).toEqual(["close acme/widgets#534"]);
	});
});
