// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	ABORT_MS,
	ATTEMPTS,
	buildBoth,
	buildCallable,
	marker,
	neverAnswers,
	PLAIN,
	readLogLines,
	run,
	SHORT_ABORT,
	SHORT_ABORT_MS,
	saidBy,
	sid,
	stub,
	UNREACHABLE,
} from "./lib/jev-advisory-testkit.ts";

describe("an outage", () => {
	it("gives up inside the abort ceiling on a stub that never answers", async () => {
		const base = await stub(neverAnswers);
		const t0 = Date.now();
		const res = await run(PLAIN, buildCallable(base, SHORT_ABORT));
		const elapsed = Date.now() - t0;
		expect(readLogLines()[0].outcome).toBe("outage");
		expect(saidBy(res)).toContain("could not reach its vendor");
		// #1885
		expect(elapsed).toBeGreaterThanOrEqual(SHORT_ABORT_MS * ATTEMPTS);
		expect(elapsed).toBeLessThan(ABORT_MS * ATTEMPTS);
	}, 20_000);

	it("hangs the full `ABORT_MS` per attempt where no override is set", async () => {
		const base = await stub(neverAnswers);
		const t0 = Date.now();
		await run(PLAIN, buildCallable(base));
		// #1885
		expect(Date.now() - t0).toBeGreaterThanOrEqual(ABORT_MS * ATTEMPTS);
		expect(readLogLines()[0].outcome).toBe("outage");
	}, 20_000);

	it("reads an unreachable host as an outage, and says so", async () => {
		const res = await run(PLAIN, buildCallable(UNREACHABLE));
		expect(readLogLines()[0].outcome).toBe("outage");
		expect(saidBy(res)).toContain("could not reach its vendor");
	});

	it("treats an error status as an outage rather than an answer", async () => {
		const base = await stub((_body, res) => {
			res.writeHead(500, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message: "upstream is unwell" } }));
		});
		await run(PLAIN, buildCallable(base));
		expect(readLogLines()[0].outcome).toBe("outage");
	});

	it("notices once a session and logs every time after", async () => {
		const env = buildCallable(UNREACHABLE);
		const first = await run(PLAIN, env);
		const second = await run(PLAIN, env);
		expect(saidBy(first)).toContain("could not reach its vendor");
		expect(saidBy(second)).toBe("");
		expect(readLogLines().map((l) => l.outcome)).toEqual(["outage", "outage"]);
	});

	it("spends its own counter and never the warn budget", async () => {
		await run(PLAIN, buildCallable(UNREACHABLE));
		expect(
			fs.readFileSync(marker(`.jev-advisory-outage-${sid}`), "utf8").trim(),
		).toBe("1");
		expect(fs.existsSync(marker(`.jev-advisory-nagged-${sid}`))).toBe(false);
	});
});

// #255
describe("a turn the abort killed", () => {
	async function hangingThenAnswering(hangs: number, probability: number) {
		const seen = { count: 0 };
		const base = await stub((_body, res) => {
			seen.count++;
			if (seen.count <= hangs) return;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					answers: buildBoth(probability),
				}),
			);
		});
		return { base, seen };
	}

	it("re-asks once and logs the answer the second attempt gave", async () => {
		const { base, seen } = await hangingThenAnswering(1, 0.91);

		const res = await run(PLAIN, buildCallable(base, SHORT_ABORT));

		expect(seen.count).toBe(2);
		expect(readLogLines()).toHaveLength(1);
		expect(readLogLines()[0].outcome).toBe("flagged");
		expect(readLogLines()[0].retries).toBe(1);
		expect(saidBy(res)).toContain("JEV ADVISORY");
	}, 20_000);

	it("counts the re-ask against no outage at all", async () => {
		const { base } = await hangingThenAnswering(1, 0.1);

		await run(PLAIN, buildCallable(base, SHORT_ABORT));

		expect(readLogLines()[0].outcome).toBe("clear");
		expect(fs.existsSync(marker(`.jev-advisory-outage-${sid}`))).toBe(false);
	}, 20_000);

	it("re-asks no more than once, and says so on the outage", async () => {
		const { base, seen } = await hangingThenAnswering(9, 0.91);

		await run(PLAIN, buildCallable(base, SHORT_ABORT));

		expect(seen.count).toBe(ATTEMPTS);
		expect(readLogLines()[0].outcome).toBe("outage");
		expect(readLogLines()[0].retries).toBe(ATTEMPTS - 1);
	}, 20_000);

	it("never re-asks a failure the abort did not cause", async () => {
		await run(PLAIN, buildCallable(UNREACHABLE));

		expect(readLogLines()[0].outcome).toBe("outage");
		expect(readLogLines()[0].retries).toBeUndefined();
	});

	it("never re-asks a reply it simply could not read", async () => {
		const base = await stub((_body, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({ answers: { puts_choice: { type: "boolean" } } }),
			);
		});

		await run(PLAIN, buildCallable(base));

		expect(readLogLines()[0].outcome).toBe("malformed");
		expect(readLogLines()[0].retries).toBeUndefined();
	});
});
