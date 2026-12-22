// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	fakeClaude,
	JOB,
	setUpParkedLaunch,
	twoTicks,
} from "./lib/refill-loop-parks-testkit.ts";
import {
	at,
	LISTED,
	markerPath,
	readLines,
	refillSandbox,
	runTicks,
	seat,
	settled,
} from "./lib/refill-loop-run-testkit.ts";

const oneTick = () =>
	settled(runTicks(1, 0, { WFC_GH: at("gh") }), "run with a parked launch");

refillSandbox();

describe("a parked launch (#2699)", () => {
	setUpParkedLaunch();

	describe("whose session has left the listing (#3940)", () => {
		const Unlabel = "issue edit 7 --repo o/r --remove-label parked";
		const buildReply = (text: string) => ({
			type: "assistant",
			timestamp: new Date().toISOString(),
			message: { content: [{ type: "text", text }] },
		});

		const transcript = () => path.join(seat, "projects", "p", "s-job7.jsonl");

		const writeMarkerAMinuteOld = (file: string, text: string) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, text);
			const parkedAt = new Date(Date.now() - 60_000);
			fs.utimesSync(file, parkedAt, parkedAt);
		};

		const parkedAMinuteAgo = () => {
			writeMarkerAMinuteOld(
				markerPath("s-job7"),
				`seat ${seat}\njob ${JOB}\n7\n`,
			);
			fs.mkdirSync(path.dirname(transcript()), { recursive: true });
		};

		it("takes the label and the marker off where it ended unblocked, as after a `!` answer", async () => {
			parkedAMinuteAgo();
			fs.writeFileSync(
				transcript(),
				`${JSON.stringify(buildReply("Merged.\n\nresult: closed #7"))}\n`,
			);
			fakeClaude([LISTED]);
			const r = await oneTick();
			expect(r.status).toBe(0);
			expect(readLines(at("gh-calls"))).toContain(Unlabel);
			expect(fs.existsSync(markerPath("s-job7"))).toBe(false);
			expect(r.stdout).toContain("ended unblocked: parked off #7");
		});

		it("keeps the label, logged, where its transcript will not read", async () => {
			parkedAMinuteAgo();
			fs.mkdirSync(transcript());
			fakeClaude([LISTED]);
			const r = await twoTicks();
			expect(r.status).toBe(0);
			expect(readLines(at("gh-calls"))).not.toContain(Unlabel);
			expect(r.stdout).toContain("transcript unread for s-job7");
		});
	});
});
