// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { alarmTicketTender } from "./alarm-ticket.js";
import { noop } from "./noop.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const ALARM = { name: "queue-wait", run: 1, at: 0, count: 1 };
const IDLE = { control: null, launches: [] };

let markers: string;
beforeEach(() => {
	markers = fs.mkdtempSync(path.join(os.tmpdir(), "alarm-ticket-"));
});
afterEach(() => fs.rmSync(markers, { recursive: true, force: true }));

it("ticks the criterion before closing the ticket once main moves", () => {
	let body = "";
	const calls: string[] = [];
	const tend = alarmTicketTender(
		{
			openIssue: () => (body === "" ? null : { number: 3, labels: [], body }),
			fileIssue: (_args, input) => {
				body = input;
				return { status: 0, stdout: "Filed #3: https://x/3\n", stderr: "" };
			},
			refresh: (n, b) => {
				body = b;
				calls.push(`refresh #${n}`);
				return "refreshed";
			},
			addLabels: noop,
			close: (n, comment) => {
				calls.push(`close #${n}: ${comment}`);
			},
		},
		markers,
	);

	tend({ main: A, alarms: [ALARM], loop: IDLE });
	expect(tend({ main: B, alarms: [], loop: IDLE })).toEqual([
		"alarm ticket: closed #3.",
	]);

	expect(calls).toEqual([
		"refresh #3",
		`close #3: \`main\` moved from \`${A}\` to \`${B}\`.`,
	]);
	expect(body).toContain(
		"- [x] The cause is fixed, and `main` moves again or the alarm passes.",
	);
});

const HOUR = 3600 * 1000;

const buildFilingTender = () => {
	const filed: string[] = [];
	const tend = alarmTicketTender(
		{
			openIssue: () => null,
			fileIssue: (_args, input) => {
				filed.push(input);
				return { status: 0, stdout: "Filed #3: https://x/3\n", stderr: "" };
			},
			refresh: () => "refreshed",
			addLabels: noop,
			close: noop,
		},
		markers,
	);
	return { filed, tend };
};

it.each([
	["a three-day pause ended 13 h before", 72, 13, false],
	["a three-day pause ended 15 h before", 72, 15, true],
	["a one-hour pause ended 2 h before", 1, 2, true],
	["a one-hour pause began 1 h after", 1, -2, true],
	["a three-hour pause began 1 h before and ended 2 h after", 3, -2, false],
])(
	"a red Landing quiet 14h run after %s (#8287)",
	(_name, length, since, isFiled) => {
		const { filed, tend } = buildFilingTender();
		const until = 100 * HOUR;

		tend({
			main: A,
			alarms: [
				{
					name: "Landing quiet 14h",
					run: 1,
					at: until + since * HOUR,
					count: 1,
				},
			],
			loop: {
				control: { lastPause: { at: until - length * HOUR, until } },
				launches: [],
			},
		});

		expect(filed).toHaveLength(isFiled ? 1 : 0);
	},
);

it.each([
	["Landing quiet 14h", 13, 0],
	["Landing quiet 14h", 15, 1],
	["Landing quiet 14h", -1, 1],
	["Queue ref waiting 2h", 13, 1],
])(
	"a red %s run with the loop's last launch %i h before files %i ticket(s) (#8609)",
	(name, ago, count) => {
		const { filed, tend } = buildFilingTender();
		const at = 100 * HOUR;

		tend({
			main: A,
			alarms: [{ name, run: 1, at, count: 1 }],
			loop: { control: null, launches: [{ launchedAt: at - ago * HOUR }] },
		});

		expect(filed).toHaveLength(count);
	},
);
