// @vitest-environment node
import { expect, it } from "vitest";
import { baseRedFiler } from "./base-red-issue.js";
import { noop } from "./noop.js";

const M = "f".repeat(40);

const filer = (
	deps: Partial<Parameters<typeof baseRedFiler>[0]>,
): ReturnType<typeof baseRedFiler> =>
	baseRedFiler({
		openIssue: () => null,
		fileIssue: () => ({
			status: 0,
			stdout: "Filed #9: https://x/9\n",
			stderr: "",
		}),
		refresh: () => "refreshed #9.",
		addLabels: noop,
		close: noop,
		...deps,
	});

it("files the ticket where none is open for the refill loop to take, naming main's sha and each file red there", () => {
	const filed: { args: string[]; body: string }[] = [];

	const ticket = filer({
		fileIssue: (argv, input) => {
			filed.push({ args: argv, body: input });
			return { status: 0, stdout: "Filed #9: https://x/9\n", stderr: "" };
		},
	}).fileBaseRed(M, ["scripts/x.test.ts", "scripts/y.test.ts"]);

	expect(ticket).toEqual({
		line: "Filed #9: https://x/9",
		n: 9,
		url: "https://x/9",
	});
	const [{ args, body }] = filed;
	expect(args).toEqual(
		expect.arrayContaining(["urgent", "bug", "takes:implement"]),
	);
	expect(body).toContain(`- Main: \`${M}\``);
	expect(body).toContain("- `scripts/x.test.ts`\n- `scripts/y.test.ts`");
	expect(body).toContain("the queue holds every batch red only on them.");
});

it("refreshes the open ticket in place of filing a second", () => {
	const refreshed: string[] = [];
	let filings = 0;

	const ticket = filer({
		openIssue: () => ({ number: 9, labels: ["urgent", "bug"], body: "" }),
		refresh: (_, body) => {
			refreshed.push(body);
			return "refreshed #9.";
		},
		fileIssue: () => {
			filings++;
			return { status: 0, stdout: "", stderr: "" };
		},
	}).fileBaseRed(M, ["scripts/x.test.ts"]);

	expect(filings).toBe(0);
	expect(ticket.line).toMatch(/^base-red ticket: refreshed #9\./);
	expect(ticket.n).toBe(9);
	expect(refreshed[0]).toContain("- `scripts/x.test.ts`");
});

it("names the whole suite where main's red named no file", () => {
	const filed: string[] = [];

	filer({
		fileIssue: (_, input) => {
			filed.push(input);
			return { status: 0, stdout: "Filed #9: https://x/9\n", stderr: "" };
		},
	}).fileBaseRed(M, []);

	expect(filed[0]).toContain("found the whole suite, naming no file, failing");
	expect(filed[0]).not.toContain("Failing:");
	expect(filed[0]).toContain("- [ ] The whole suite passes on `main`.");
});
