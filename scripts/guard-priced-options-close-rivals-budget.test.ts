// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	BOTH,
	CLOSE,
	counter,
	founder,
	round,
	seed,
	stop,
	TITLED,
	withMarker,
	write,
} from "./lib/close-rivals-testkit.ts";

describe("its budget", () => {
	it("stops at its own cap of 3", () => {
		write(founder());
		for (let n = 1; n <= 3; n++)
			expect(stop(round(BOTH, { n }))).toContain(CLOSE);
		expect(stop(round(BOTH, { n: 4 }))).toBe("");
	});

	it("promises no refusal of the re-send on the refusal that spends its cap (#1808)", () => {
		write(founder());
		for (let n = 1; n <= 2; n++)
			expect(stop(round(BOTH, { n }))).toContain("is refused again");
		const last = stop(round(BOTH, { n: 3 }));
		expect(last).toContain(CLOSE);
		expect(last).not.toContain("refused again");
		expect(last).toContain(
			"Re-pricing is not a check. This is this check's last refusal this session, so it will not refuse the re-send: do the look before sending it.",
		);
	});

	it("counts outside the session ceiling, bounded only by its own cap (#1067)", () => {
		write(founder());
		const unpriced = withMarker(
			"❓ **Q1** — Which?\n\nRelation: rivals\n\n(A) x\n\n(B) y\n\n➡ (A).",
		);
		const close = (n: number) => withMarker(round(BOTH, { n }));
		expect(stop(unpriced, { job: true })).toContain("no Confidence line");
		expect(stop(unpriced, { job: true })).toContain("no Confidence line");
		expect(stop(close(2), { job: true })).toContain(CLOSE);
		expect(stop(close(3), { job: true })).toContain(CLOSE);
		expect(stop(close(4), { job: true })).toContain(CLOSE);
		expect(stop(close(5), { job: true })).toBe("");
		const filing = stop("Done.", { job: true });
		expect(filing).toContain("carrying neither status marker");
		expect(filing).not.toContain("last Stop block of the session");
	});

	it("leaves the ceiling counter unchanged on a block of its own", () => {
		write(founder());
		expect(stop(round(BOTH))).toContain(CLOSE);
		expect(counter(".priced-options-session-nagged-")).toBe(0);
		expect(counter(".close-rivals-nagged-")).toBe(1);
	});

	it("charges the ceiling once on a block it shares with another defect", () => {
		write(founder());
		expect(stop(`${TITLED}\n\n${round(BOTH, { n: 2 })}`)).toContain(CLOSE);
		expect(counter(".priced-options-session-nagged-")).toBe(1);
		expect(counter(".close-rivals-nagged-")).toBe(1);
		expect(counter(".priced-options-nagged-")).toBe(1);
	});

	it.each([
		["spent", 5],
		["at the shape reserve", 4],
	])(
		"still refuses with the ceiling %s, carrying only its own refusal (#1067)",
		(_, spent) => {
			write(founder());
			seed(".priced-options-session-nagged-", spent);
			const reason = stop(`${TITLED}\n\n${round(BOTH, { n: 2 })}`);
			expect(reason).toContain(CLOSE);
			expect(reason).not.toContain("bold or titled name");
			expect(reason).not.toContain("last Stop block of the session");
			expect(reason).not.toContain("for reply shape alone");
			expect(counter(".priced-options-session-nagged-")).toBe(spent);
			expect(counter(".close-rivals-nagged-")).toBe(1);
			expect(counter(".priced-options-nagged-")).toBe(0);
		},
	);

	it("says past the spent ceiling that only the exempt checks still block", () => {
		write(founder());
		seed(".priced-options-session-nagged-", 5);
		seed(".close-rivals-nagged-", 2);
		const reason = stop(round(BOTH));
		expect(reason).toContain(CLOSE);
		expect(reason).toContain("session ceiling is spent");
		expect(reason).toContain(
			"Any per-counter notice below this one is superseded",
		);
	});

	it("charges the ceiling's last block, with its notice, on a close and filing turn at the reserve", () => {
		write(founder());
		seed(".priced-options-session-nagged-", 4);
		const reason = stop(round(BOTH), { job: true });
		expect(reason).toContain(CLOSE);
		expect(reason).toContain("last Stop block of the session");
		expect(counter(".priced-options-session-nagged-")).toBe(5);
		expect(counter(".close-rivals-nagged-")).toBe(1);
	});

	it("spends the shape tier's share, with its notice, on a close and shape turn", () => {
		write(founder());
		seed(".priced-options-session-nagged-", 3);
		const reason = stop(`${TITLED}\n\n${round(BOTH, { n: 2 })}`);
		expect(reason).toContain(CLOSE);
		expect(reason).toContain("bold or titled name");
		expect(reason).toContain("for reply shape alone");
		expect(counter(".priced-options-session-nagged-")).toBe(4);
	});

	it("leaves the reserved last block to the filing checks", () => {
		write(founder());
		seed(".priced-options-session-nagged-", 4);
		expect(stop(withMarker(round(BOTH)), { job: true })).toContain(CLOSE);
		expect(stop("Done.", { job: true })).toContain(
			"carrying neither status marker",
		);
	});
});
