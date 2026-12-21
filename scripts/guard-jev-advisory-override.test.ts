// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	ABORT_MS,
	ATTEMPTS,
	answerWith,
	buildBoth,
	buildCallable,
	PLAIN,
	readLogLines,
	run,
	stub,
} from "./lib/jev-advisory-testkit.ts";

describe("the abort budget's override (#1024)", () => {
	const slowMs = 1200;

	async function answeringSlowly(afterMs: number) {
		return stub((_body, res) => {
			setTimeout(() => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						answers: buildBoth(0.1),
					}),
				);
			}, afterMs);
		});
	}

	const pastAnyMisread = 500;

	it.each([
		["", pastAnyMisread],
		[" ", pastAnyMisread],
		["0", pastAnyMisread],
		["-250", pastAnyMisread],
		["250ms", pastAnyMisread],
		["2.5", pastAnyMisread],
		["1e3", slowMs],
		["0x10", pastAnyMisread],
	])("ignores %j and keeps `ABORT_MS`", async (raw, answerAfterMs) => {
		await run(
			PLAIN,
			buildCallable(await answeringSlowly(answerAfterMs), {
				WFC_JEV_ABORT_MS: raw,
			}),
		);
		expect(readLogLines()[0].outcome).toBe("clear");
	});

	it("takes a positive whole number of milliseconds", async () => {
		await run(
			PLAIN,
			buildCallable(await answeringSlowly(slowMs), {
				WFC_JEV_ABORT_MS: " 250 ",
			}),
		);
		expect(readLogLines()[0].outcome).toBe("outage");
	});

	it("caps a value above `ABORT_MS` at it", async () => {
		const pastTheCapMs = ABORT_MS + 1500;
		let asked = 0;
		const base = await stub((_body, res) => {
			asked++;
			setTimeout(() => answerWith(res, 0.1), asked === 1 ? pastTheCapMs : 0);
		});
		// #1885
		await run(PLAIN, buildCallable(base, { WFC_JEV_ABORT_MS: "60000" }));
		expect(asked).toBe(ATTEMPTS);
		expect(readLogLines()[0].outcome).toBe("clear");
		expect(readLogLines()[0].retries).toBe(1);
	}, 20_000);
});
