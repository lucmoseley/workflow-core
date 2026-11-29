// @vitest-environment node
import { expect, it } from "vitest";
import { tickBeforeClose, unmetCriteria } from "./ticket-criteria.js";

const refreshed = (body: string, criterion: string) => {
	const calls: [number, string][] = [];
	tickBeforeClose(7, body, criterion, (n, text) => calls.push([n, text]));
	return calls;
};
const tickedBody = (body: string, criterion: string) =>
	refreshed(body, criterion)[0]?.[1] ?? body;

it("ticks the named criterion and leaves a waived one, any other, and the rest of the body as they are", () => {
	const body = `## What to build

- [ ] not a criterion

## Acceptance criteria

- [ ] The cause is fixed, at \`$&\`.
- [x] Already done.
- [ ] Dropped. **waived:** out of scope
- [ ] Added by hand.

## Notes

- [ ] not a criterion either
`;

	const ticked = tickedBody(body, "The cause is fixed, at `$&`.");

	expect(unmetCriteria(ticked).map((i) => i.text)).toEqual(["Added by hand."]);
	expect(ticked).toBe(body.replace("- [ ] The cause", "- [x] The cause"));
	expect(refreshed(body, "The cause is fixed, at `$&`.")).toEqual([
		[7, ticked],
	]);
	expect(refreshed(ticked, "The cause is fixed, at `$&`.")).toEqual([]);
});

it("refreshes no body with no criteria section", () => {
	expect(refreshed("## What to build\n\n- [ ] x\n", "x")).toEqual([]);
});

it("ticks the criteria section's box, not an identical one above it", () => {
	const body =
		"## What to build\n\n- [ ] x\n\n## Acceptance criteria\n\n- [ ] x\n";

	expect(tickedBody(body, "x")).toBe(
		"## What to build\n\n- [ ] x\n\n## Acceptance criteria\n\n- [x] x\n",
	);
});

it("ticks a CRLF body, keeping its line endings", () => {
	expect(tickedBody("## Acceptance criteria\r\n\r\n- [ ] x\r\n", "x")).toBe(
		"## Acceptance criteria\r\n\r\n- [x] x\r\n",
	);
});
