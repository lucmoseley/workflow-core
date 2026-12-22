// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { recordsDir } from "./lib/hook-record.js";
import { markersDir } from "./lib/marker-root.js";
import { GOOD } from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	run,
	runGuard,
	runGuardCli,
	runInJobWithMessage,
	runWithMessage,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("the message it sends back", () => {
	const blocked = () => run(transcriptWith("❓ **Q1** - **X**: pick one."));

	it("prints no round template back at the founder", () => {
		const block = blocked();
		const whole = block?.reason ?? "";
		expect(whole).not.toContain("❓");
		expect(whole).not.toContain("Confidence:");
		expect(whole).not.toContain("(A) <the first option");
	});

	it("opens on the machine-directed notice, then the whole correction", () => {
		const block = blocked();
		const reason = block?.reason ?? "";
		const [notice, ...rest] = reason.split("\n\n");
		expect(notice).toContain("machine-directed");
		expect(notice).toContain("nothing for you to answer");
		expect(reason).toContain("Q1:");
		expect(rest.join("\n\n")).toContain("RE-SEND");
	});

	it("emits no systemMessage at all", () => {
		expect(blocked()).not.toHaveProperty("systemMessage");
	});

	it("names no question where the fault was not a question's", () => {
		const reason =
			runInJobWithMessage("Landed it.\n\nresult: done\n\nShall I push?")
				?.reason ?? "";
		expect(reason).not.toContain("Q1:");
	});

	it("asks for the corrected question only, indexed by a needs-input line", () => {
		const reason = blocked()?.reason ?? "";
		expect(reason).toContain("RE-SEND ONLY THE CORRECTED QUESTION");
		expect(reason).toContain("not the whole round");
		expect(reason).toContain("`needs input:` line enumerating");
	});

	const blockedAt = () =>
		runGuard(transcriptWith("❓ **Q1** - **X**: pick one."), null, {
			WFC_OUTPUT_STYLE: undefined,
		})?.reason ?? "";

	it("points at core-voice.md where the host declares no output style", () => {
		const reason = blockedAt();
		expect(reason).toContain("`.claude/output-styles/core-voice.md`");
	});

	it("points at the host's declared output style (#448)", () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({
				overrides: { output_style: ".claude/output-styles/manta-voice.md" },
			}),
		);
		const reason = blockedAt();
		expect(reason).toContain("`.claude/output-styles/manta-voice.md`");
		expect(reason).not.toContain("core-voice.md");
	});

	it("says the two templates compose, so the round marker is not the defect", () => {
		const reason = blocked()?.reason ?? "";
		expect(reason).toContain("compose");
	});

	it("forbids inventing a figure to satisfy the check", () => {
		const reason =
			run(transcriptWith("❓ **Q1** - **X**: pick one."))?.reason ?? "";
		expect(reason).toContain("a figure you made up to satisfy this check");
	});
});

describe("the loop is bounded", () => {
	it("blocks three times then lets the turn through", () => {
		const file = transcriptWith("❓ **Q1** - **X**: pick one.");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)).toBeNull();
	});

	it("counts nothing on a turn it allows", () => {
		const good = transcriptWith(GOOD);
		expect(run(good)).toBeNull();
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});
});

describe("it fails silent", () => {
	it("exits 0 and says nothing on a payload that is not JSON", () => {
		const res = runGuardCli({
			stdin: "not json",
			cwd: dir,
			env: { ...process.env, WFC_REPO_ROOT: dir },
		});
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("");
	});

	it("exits 0 and says nothing when the transcript is missing", () => {
		expect(run(path.join(dir, "absent.jsonl"))).toBeNull();
	});

	it("exits 0 and says nothing on a transcript of unparseable lines", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		fs.writeFileSync(file, "{{{\nnot json\n");
		expect(run(file)).toBeNull();
	});

	it("exits 0 and says nothing with no session_id", () => {
		const res = runGuardCli({
			stdin: "{}",
			cwd: dir,
			env: { ...process.env, WFC_REPO_ROOT: dir },
		});
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("");
	});
});

describe("it leaves proof that it ran (mantahostels#872)", () => {
	const readRecords = () => {
		const file = path.join(
			recordsDir(dir),
			`.hook-ran-guard-priced-options-${sid}`,
		);
		if (!fs.existsSync(file)) return [];
		return fs
			.readFileSync(file, "utf8")
			.split("\n")
			.filter((l) => l.trim())
			.map((l) => JSON.parse(l));
	};

	const readLastRecord = () => readRecords()[readRecords().length - 1] ?? null;

	it("records a turn it allowed", () => {
		expect(run(transcriptWith(GOOD))).toBeNull();
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "message" });
	});

	it("records a turn it blocked, without touching the block counter's job", () => {
		expect(run(transcriptWith("❓ **Q1** - **X**: pick one."))?.decision).toBe(
			"block",
		);
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "message" });
		expect(
			fs.readFileSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
				"utf8",
			),
		).toBe("1\n");
	});

	it("records an empty message", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		fs.writeFileSync(
			file,
			`${JSON.stringify({ type: "user", message: { content: "ask" } })}\n`,
		);
		expect(run(file)).toBeNull();
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "empty-message" });
	});

	it("records a missing transcript", () => {
		run(path.join(dir, "absent.jsonl"));
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "no-transcript" });
	});

	it("records every invocation, not only the blocking ones", () => {
		const good = transcriptWith(GOOD);
		run(good);
		run(good);
		run(good);
		expect(readRecords()).toHaveLength(3);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});

	it("names the route the message came from", () => {
		run(transcriptWith(GOOD));
		expect(readLastRecord()).toMatchObject({
			source: "transcript",
			payloadLen: null,
		});
		expect(readLastRecord()?.transcriptLen).toBeGreaterThan(0);
	});

	it("takes the text off the payload when the harness supplies it", () => {
		runWithMessage(GOOD);
		expect(readLastRecord()).toMatchObject({
			outcome: "message",
			source: "payload",
			payloadLen: GOOD.length,
			transcriptLen: null,
		});
	});

	it("still blocks when the record cannot be written", () => {
		fs.mkdirSync(
			path.join(recordsDir(dir), `.hook-ran-guard-priced-options-${sid}`),
			{ recursive: true },
		);
		expect(run(transcriptWith("❓ **Q1** - **X**: pick one."))?.decision).toBe(
			"block",
		);
	});
});
