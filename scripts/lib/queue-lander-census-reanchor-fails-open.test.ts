// @vitest-environment node
import { describe, expect, it } from "vitest";
import { censusFailsOpenFiler } from "./census-fails-open-issue.mts";
import { LIB_CORE } from "./check-instruction-surface-testkit.ts";
import { commitAt, git, work } from "./lander-testkit.ts";
import { noop } from "./noop.js";
import {
	captureStderr,
	installCensusSandbox,
	label,
	mergeTwo,
	readSeedSha,
	rowAt,
} from "./queue-lander-census-testkit.ts";

installCensusSandbox();

describe("the lander's census re-anchor (#7775)", () => {
	it("leaves a row that now fails open expired and files one severe ticket for it, and no second while that ticket is open, commenting a different payload on it once (#8179, #8297)", () => {
		const seed = readSeedSha();
		const open: { title: string; number: number; body: string }[] = [];
		const filings: string[][] = [];
		const refreshed: number[] = [];
		const comments: string[] = [];
		const failsOpen = censusFailsOpenFiler({
			openIssue: (title) => {
				const found = open.find((i) => i.title === title);
				return found
					? {
							number: found.number,
							labels: ["urgent", "bug", "takes:implement", "kind:ticket"],
							body: found.body,
						}
					: null;
			},
			fileIssue: (args, body) => {
				filings.push(args);
				const number = 40 + filings.length;
				open.push({
					title: args[args.indexOf("--title") + 1] ?? "",
					number,
					body,
				});
				return {
					status: 0,
					stdout: `Filed #${number}: https://x/${number}\n`,
					stderr: "",
				};
			},
			refresh: (n) => {
				refreshed.push(n);
				return `Refreshed #${n}.`;
			},
			readIssueTexts: (n) => [
				...open.filter((i) => i.number === n).map((i) => i.body),
				...comments,
			],
			comment: (_n, text) => {
				comments.push(text);
			},
			addLabels: noop,
			close: noop,
		});
		const logged = captureStderr();

		const first = mergeTwo(
			seed,
			commitAt("a", seed, () => label('""')),
			commitAt("b", seed),
			{ failsOpen },
		);
		expect(git(work, "log", "-1", "--format=%s", first)).not.toMatch(
			/^Re-anchor census rows/,
		);
		expect(rowAt(first)).toEqual(rowAt(seed));
		expect(logged()).toMatch(
			/^queue-lander: GUARD-CHANGED {2}scripts\/lib\/issue-create-label\.js has changed since it was measured .*census payloads tried, gate print differently/m,
		);
		expect(logged()).not.toContain("already names this");
		mergeTwo(first, commitAt("c", first), commitAt("d", first), {
			failsOpen,
		});

		expect(filings, logged()).toHaveLength(1);
		const [filing] = filings;
		expect(
			filing?.slice(filing.indexOf("--severe"), filing.indexOf("--severe") + 2),
		).toEqual(["--severe", "fails-open"]);
		expect(open[0]?.title).toContain(LIB_CORE);
		expect(open[0]?.body).toContain("`a`, `b`");
		expect(refreshed).toEqual([]);
		expect(logged()).toMatch(/^queue-lander: Filed #41: https:\/\/x\/41$/m);
		expect(logged()).toMatch(
			/^queue-lander: fails-open ticket: #41 is open and already names this\.$/m,
		);
		expect(comments).toEqual([]);

		const said = (tip: string, name: string) =>
			`a payload it refused at its anchor 111111111 now pass at ${tip}: ${name} from deny to silence.`;
		const filed = open[0]?.body;
		expect(
			failsOpen([{ rel: LIB_CORE, said: said("222222222", "other") }], ["e"]),
		).toEqual([
			"fails-open ticket: #41 is open, and this batch's payloads are commented on it.",
		]);
		failsOpen([{ rel: LIB_CORE, said: said("333333333", "other") }], ["f"]);
		expect(comments).toEqual([
			`**Fails open:** \`${LIB_CORE}\`: ${said("222222222", "other")}\n\nBatch members: \`e\`.`,
		]);
		expect(open[0]?.body).toBe(filed);
		expect(filings).toHaveLength(1);
	});
});
