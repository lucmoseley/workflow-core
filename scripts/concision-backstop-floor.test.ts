// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	buildEnv,
	cfg,
	git,
	implementRan,
	ME,
	markersDir,
	OTHER,
	record,
	repo,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

backstopFixture();

describe("the /implement floor — mantahostels#2769", () => {
	const tinyCode = (sid = ME) => {
		write("scripts/tiny.ts", "export const x = 1;\n");
		record("scripts/tiny.ts", sid);
	};

	it("nags a tiny code change when this session ran /implement", () => {
		implementRan();
		tinyCode();

		const reason = run("stop") ?? "";
		expect(reason).toContain("code-review");
		expect(reason).toContain("(mantahostels#2769)");
	});

	it("leaves a session that never ran /implement on the 20-line floor", () => {
		tinyCode();

		expect(run("stop")).toBeNull();
	});

	it("reads only its own session's marker", () => {
		implementRan(OTHER);
		tinyCode();

		expect(run("stop")).toBeNull();
	});

	it("still nags a large change, without claiming /implement ran", () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain("code-review");
		expect(reason).not.toContain("(#2769)");
	});

	it("does not lower the prose threshold", () => {
		implementRan();
		write("docs/mine.md", "three short words\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});

	it("reads the marker inject-tracker-docs.js actually writes", () => {
		const sid = "sid.with.dots";
		const injected = runInProcess(
			path.resolve(__dirname, "inject-tracker-docs.js"),
			[],
			{
				stdin: JSON.stringify({
					session_id: sid,
					hook_event_name: "UserPromptSubmit",
					prompt: "/implement 2769",
				}),
				env: { ...buildEnv(), CLAUDE_CONFIG_DIR: cfg, WFC_GH: "false" },
			},
		);
		expect(injected.status).toBe(0);
		expect(injected.stdout).not.toBe("");

		run("start", sid);
		tinyCode(sid);

		expect(run("stop", sid)).toContain("(mantahostels#2769)");
	});

	it("stays silent when a valid review marker already covers the change", () => {
		implementRan();
		tinyCode();
		const base = fs
			.readFileSync(path.join(markersDir(), `.concision-base-${ME}`), "utf8")
			.trim();
		fs.writeFileSync(
			path.join(markersDir(), `.codereview-pass-${ME}`),
			`base=${base}\nfindings=0\n`,
		);

		expect(run("stop")).toBeNull();
	});

	it("nags a mode-only change, which reports no churn at all", () => {
		write("scripts/moded.sh", "echo hi\n");
		git("add", "scripts/moded.sh");
		git("commit", "-qm", "a script to chmod", "--", "scripts/moded.sh");
		fs.rmSync(path.join(markersDir(), `.concision-base-${ME}`));
		run("start");
		fs.chmodSync(path.join(repo, "scripts/moded.sh"), 0o755);
		record("scripts/moded.sh", ME);
		implementRan();

		expect(run("stop")).toContain("(mantahostels#2769)");
	});

	it("stays silent when this session changed no code at all", () => {
		implementRan();
		write("docs/mine.md", "one\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});
});
