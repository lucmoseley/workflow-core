import { describe, expect, it } from "vitest";
import { type QueuedRef, reachReport } from "./review-reach.mts";

type Change = ReturnType<Parameters<typeof reachReport>[0]["changeOf"]>;

const A = "a".repeat(40);
const B = "b".repeat(40);
const FORK = "f".repeat(40);

const changes =
	(by: Record<string, Change>) =>
	({ name }: QueuedRef): Change =>
		by[name] ?? { ok: true, value: { fork: FORK, paths: [] } };

const report = (
	refs: QueuedRef[],
	by: Record<string, Change>,
	ownRef: string | null = null,
) =>
	reachReport({
		touched: ["x.js", "y.md"],
		ownRef,
		refs,
		mainRef: "origin/main",
		changeOf: changes(by),
	});

describe("the Reach axis's list of queued refs meeting the diff (#8097)", () => {
	it("names only the shared paths of a ref that meets the diff, with the command that reads its change there", () => {
		const out = report([{ name: "queue/near", sha: A }], {
			"queue/near": {
				ok: true,
				value: { fork: FORK, paths: ["x.js", "z.js", "y.md"] },
			},
		});

		expect(out).toBe(
			[
				"Other queued refs that touch a path this diff touches, each with the command that reads its change there:",
				"  queue/near at aaaaaaaaa: x.js, y.md",
				`    git diff ${FORK} ${A} -- x.js y.md`,
				"",
			].join("\n"),
		);
	});

	it("leaves out the session's own ref and a ref that meets none of the diff's paths, counting only the others", () => {
		const out = report(
			[
				{ name: "queue/mine", sha: A },
				{ name: "queue/far", sha: B },
			],
			{
				"queue/mine": { ok: true, value: { fork: FORK, paths: ["x.js"] } },
				"queue/far": { ok: true, value: { fork: FORK, paths: ["z.js"] } },
			},
			"queue/mine",
		);

		expect(out).toBe(
			"No other queued ref touches a path this diff touches (1 read).\n",
		);
	});

	it("names a ref whose change will not read, with why, rather than skipping it", () => {
		const out = report([{ name: "queue/stray", sha: B }], {
			"queue/stray": { ok: false, why: "git exited 1" },
		});

		expect(out).toContain(
			"  queue/stray at bbbbbbbbb: its change since origin/main will not read (git exited 1); read it by hand",
		);
	});
});
