// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { committedRepoTemplate, defineTemplate } from "./git-fixture.ts";
import { queueExitLogger, queueExitLogPath } from "./queue-exit-log.js";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const tmp = () => {
	const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qexit-")));
	dirs.push(d);
	return d;
};
const DAY_MS = 24 * 60 * 60 * 1000;
const dailyAges = (days: number) =>
	Array.from({ length: days }, (_, i) => (days - i) * DAY_MS);
const read = (file: string) =>
	fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

describe("queueExitLogger's store (#1215)", () => {
	const now = Date.parse("2026-10-10T00:00:00Z");
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
	});
	afterEach(() => vi.useRealTimers());
	const at = (ago: number) => new Date(now - ago).toISOString();
	const hourMs = DAY_MS / 24;
	const logTo = (file: string | null) => {
		const said: string[] = [];
		const log = queueExitLogger({
			file,
			kind: "bare",
			session: null,
			label: "t",
			err: { write: (s: string) => said.push(s) },
		});
		return { log, said };
	};

	it("keeps 30 days, over the 14-day series #1157 files, once the oldest is a day past it", () => {
		const file = path.join(tmp(), "log.jsonl");
		const daily = dailyAges(29);
		const ages = [
			32 * DAY_MS,
			31 * DAY_MS,
			30 * DAY_MS + hourMs,
			30 * DAY_MS - hourMs,
			...daily,
		];
		fs.writeFileSync(
			file,
			ages.map((ago) => `${JSON.stringify({ at: at(ago) })}\n`).join(""),
		);
		const { log, said } = logTo(file);
		log("opened", 0);
		const lines = read(file);
		expect(lines.map((l) => l.at)).toEqual(
			[30 * DAY_MS - hourMs, ...daily, 0].map(at),
		);
		expect(lines.at(-1)).toMatchObject({ reason: "opened", kind: "bare" });
		expect(said).toEqual([]);
	});

	it("leaves the file alone until the oldest line is a day past retention", () => {
		const afterLogging = (...oldest: number[]) => {
			const file = path.join(tmp(), "log.jsonl");
			const daily = dailyAges(30);
			const rows = [...oldest, ...daily].map((ago) =>
				JSON.stringify({ at: at(ago) }),
			);
			fs.writeFileSync(file, `${rows.join("\n")}\nnot json\n`);
			logTo(file).log("opened", 0);
			return fs.readFileSync(file, "utf8");
		};
		expect(afterLogging(31 * DAY_MS - hourMs)).toContain("\nnot json\n");
		expect(
			afterLogging(31 * DAY_MS + hourMs, 30 * DAY_MS + hourMs),
		).not.toContain("not json");
	});

	it("says a line that did not land rather than throwing, and is silent with no log", () => {
		const unwritable = path.join(tmp(), "no", "log.jsonl");
		const missed = logTo(unwritable);
		expect(() => missed.log("killed", 0)).not.toThrow();
		expect(missed.said.join("")).toContain(`not logged to ${unwritable}`);
		const none = logTo(null);
		expect(() => none.log("killed", 0)).not.toThrow();
		expect(none.said).toEqual([]);
	});
});

describe("queueExitLogPath", () => {
	const withWorktree = defineTemplate((dir) => {
		committedRepoTemplate(dir);
		spawnSync(
			"git",
			["worktree", "add", "-q", "--detach", path.join(dir, "wt")],
			{
				cwd: dir,
			},
		);
	});

	it("roots a worktree's log in the canonical checkout's markers", () => {
		const repo = withWorktree.instantiate(tmp());
		const want = path.join(
			repo,
			".claude",
			"tmp",
			"markers",
			".suite-queue-exits.jsonl",
		);
		expect(queueExitLogPath(repo)).toBe(want);
		expect(queueExitLogPath(path.join(repo, "wt"))).toBe(want);
	});

	it("is null outside a git checkout", () => {
		expect(queueExitLogPath(tmp())).toBeNull();
	});
});

const loggedAs = (kind = "tsc") => {
	const file = path.join(tmp(), "log.jsonl");
	queueExitLogger({
		file,
		kind,
		session: "s",
		label: "t",
		err: { write: () => true },
	})("opened", 1000);
	return read(file)[0];
};

describe("queueExitLogger's background field (#6384)", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("writes background: true under the after-commit run's switch", () => {
		vi.stubEnv("WFC_QUEUE_BACKGROUND", "1");
		expect(loggedAs()).toMatchObject({ kind: "tsc", background: true });
	});

	it("writes no background field on a session's own run", () => {
		vi.stubEnv("WFC_QUEUE_BACKGROUND", undefined);
		expect(loggedAs()).not.toHaveProperty("background");
	});
});

describe("queueExitLogger's seed field (#7297)", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("writes the after-commit run's seed outcome on a tsc row", () => {
		vi.stubEnv("WFC_TSC_SEED", "too many typed files");
		expect(loggedAs("tsc")).toMatchObject({ seed: "too many typed files" });
	});

	it("marks the after-commit run's file once a tsc row lands, and on no other kind's (#7499)", () => {
		const mark = path.join(tmp(), "logged");
		vi.stubEnv("WFC_TSC_SEED_MARK", mark);
		loggedAs("bare");
		expect(fs.existsSync(mark)).toBe(false);
		loggedAs("tsc");
		expect(fs.existsSync(mark)).toBe(true);
	});

	it("says a mark it could not write rather than throwing (#7499)", () => {
		const mark = path.join(tmp(), "no", "logged");
		vi.stubEnv("WFC_TSC_SEED_MARK", mark);
		const said: string[] = [];
		queueExitLogger({
			file: path.join(tmp(), "log.jsonl"),
			kind: "tsc",
			session: "s",
			label: "t",
			err: { write: (s: string) => said.push(s) },
		})("opened", 0);
		expect(said.join("")).toContain(`mark ${mark} was not written`);
	});

	it("writes none on another kind's row, nor without the outcome", () => {
		vi.stubEnv("WFC_TSC_SEED", "seeded");
		expect(loggedAs("bare")).not.toHaveProperty("seed");
		vi.stubEnv("WFC_TSC_SEED", undefined);
		expect(loggedAs("tsc")).not.toHaveProperty("seed");
	});
});
