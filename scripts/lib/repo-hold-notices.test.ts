// @vitest-environment node
import cp, { type SpawnSyncOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGhAnswer } from "./gh-fake.ts";
import { buildPage, buildPrintedAnswer, stubGhRoutes } from "./gh-stub.ts";
import {
	ISSUE,
	LOGGED_OUT,
	MIN,
	NOW,
	probedCheckout,
} from "./repo-hold-fixture.ts";
import { tendHoldNotices } from "./repo-hold-notices.js";
import {
	buildHoldLines,
	holdsDir,
	liftHold,
	raiseHold,
	readHolds,
	tendHolds,
} from "./repo-holds.js";
import { shellQuote } from "./sh-quote.mts";
import { readConfig } from "./workflow-core-config.js";

let dir: string;
let repo: string;
const at = (name: string) => path.join(dir, name);

const writeConfig = (isNoticeOn = true) =>
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({
			tracker: "o/r",
			...(isNoticeOn
				? {
						founderNotice: {
							workflow: "notice.yml",
							repo: "o/r",
							mention: "someone-to-page",
						},
					}
				: {}),
		}),
	);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-hold-notices-"));
	repo = at("repo");
	probedCheckout.instantiate(repo);
	fs.mkdirSync(path.join(repo, ".claude"));
	writeConfig();
	vi.stubEnv("WFC_REFILL_DIR", dir);
	vi.stubEnv("WFC_MODULES", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const readGhLog = () =>
	fs.existsSync(at("gh-log")) ? fs.readFileSync(at("gh-log"), "utf8") : "";
const readDispatched = () =>
	[...readGhLog().matchAll(/<!-- (repo-hold-notice [^>]*) -->/g)].map(
		(m) => m[1] ?? "",
	);
const readPhases = () => readDispatched().map((m) => m.split(" ").at(-1));

const serve = ({
	isRefusing = false,
	isRunDropped = false,
	isFiling = true,
	runs = [] as { status: string }[],
	isCommentTorn = false,
} = {}) => {
	const routes = fs.mkdtempSync(path.join(dir, "gh-routes-"));
	const comments = [
		...(isCommentTorn ? ["junk"] : []),
		...(isRunDropped
			? []
			: readDispatched().map((m) => ({ body: `@x hello\n\n<!-- ${m} -->` }))),
	];
	const { gh } = stubGhRoutes(
		routes,
		{
			"issue list *": buildPrintedAnswer("[]"),
			"repos/o/r/labels": isFiling
				? buildPage("labelsPage", [
						{ name: "takes:triage" },
						{ name: "origin:incident" },
					])
				: readGhAnswer(LOGGED_OUT),
			"issue create *": buildPrintedAnswer(
				`https://github.com/o/r/issues/${ISSUE}\n`,
			),
			[`issue close ${ISSUE} *`]: buildPrintedAnswer(""),
			[`issue view ${ISSUE} *`]: buildPrintedAnswer(
				JSON.stringify({ comments }),
			),
			"run list *": buildPrintedAnswer(JSON.stringify(runs)),
			"workflow run *": isRefusing
				? readGhAnswer(LOGGED_OUT)
				: buildPrintedAnswer(""),
			"*": readGhAnswer(LOGGED_OUT),
		},
		{ log: at("gh-log"), bodies: at("bodies") },
	);
	vi.stubEnv("WFC_GH", gh);
	return gh;
};

const PAST_NO_WORK = 31 * MIN;
const PAST_UNSEEN = 16 * MIN;
const PAST_GIVE_UP = 25 * 60 * MIN;
const PAST_COOL_DOWN = 6 * 60 * MIN + MIN;

const IDLE = [{ state: "blocked", kind: "background" }];

const notices = (
	now = NOW,
	{
		agents = IDLE as { state?: string; kind?: string }[] | null,
		isPaused = false,
	} = {},
) => {
	const lines: string[] = [];
	tendHoldNotices([repo], { agents, isPaused }, now, (l) => lines.push(l));
	expect(lines.join("\n")).not.toContain("notice not tended");
	return lines.join("\n");
};

const holdTick = (now = NOW) => {
	const lines: string[] = [];
	tendHolds([repo], [repo], now, { log: (l) => lines.push(l) });
	return lines.join("\n");
};

const status = (now = NOW) => buildHoldLines([repo], now).join("\n");

const raisePark = (act = "repair main") =>
	raiseHold(repo, {
		kind: "park",
		act,
		issue: ISSUE,
		clearCheck: { command: "test -f fixed" },
		session: null,
		now: NOW,
	});
const raiseProbe = (now = NOW) =>
	raiseHold(repo, {
		id: "probe",
		kind: "probe",
		act: "repair the shared tree: resolve main: names no commit",
		issue: ISSUE,
		clearCheck: { probe: true },
		session: null,
		now,
	});

const lastWorked = () => at("last-slot-worked.json");
const slotWorkedAgo = (ms: number, now = NOW) =>
	fs.writeFileSync(
		lastWorked(),
		JSON.stringify({ workedAt: now - ms, tickedAt: now - MIN }),
	);

const breakHead = () =>
	fs.writeFileSync(path.join(repo, ".git", "HEAD"), "junk\n");
const repairHead = () =>
	fs.writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
const noticeFile = (id: string) => path.join(holdsDir(repo), `${id}.notice`);

describe("a park hold's raise notice (#3871)", () => {
	it("sends nothing while a slot worked in the last 30 min, and once when that lapses", () => {
		serve();
		raisePark();
		slotWorkedAgo(5 * MIN);
		notices();
		expect(readPhases()).toEqual([]);

		slotWorkedAgo(PAST_NO_WORK);
		notices();
		expect(readPhases()).toEqual(["raise"]);

		serve();
		notices(NOW + MIN);
		slotWorkedAgo(PAST_NO_WORK, NOW + 2 * MIN);
		notices(NOW + 2 * MIN);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("starts the 30 min again for a loop that has not ticked for them", () => {
		serve();
		raisePark();
		fs.writeFileSync(
			lastWorked(),
			JSON.stringify({
				workedAt: NOW - 24 * 60 * MIN,
				tickedAt: NOW - 24 * 60 * MIN,
			}),
		);
		notices();
		expect(readPhases()).toEqual([]);
	});

	it("counts a working session as a slot that has worked", () => {
		serve();
		raisePark();
		slotWorkedAgo(PAST_NO_WORK);
		notices(NOW, { agents: [{ state: "working", kind: "background" }] });
		expect(readPhases()).toEqual([]);
	});

	it("does not count the 30 min while the loop is paused", () => {
		serve();
		raisePark();
		slotWorkedAgo(PAST_NO_WORK);
		notices(NOW, { isPaused: true });
		expect(readPhases()).toEqual([]);
		expect(JSON.parse(fs.readFileSync(lastWorked(), "utf8")).workedAt).toBe(
			NOW,
		);
	});

	it("breaks a mention in the act's text, so it pages nobody it names", () => {
		serve();
		raisePark("ask @stranger to repair main");
		slotWorkedAgo(PAST_NO_WORK);
		notices();
		expect(readGhLog()).toContain("ask @​stranger");
		expect(readGhLog()).not.toContain("@stranger");
	});

	it("sends a clear for one lifted by hand, once its raise went", () => {
		serve();
		const { id } = raisePark();
		slotWorkedAgo(PAST_NO_WORK);
		notices();
		expect(readPhases()).toEqual(["raise"]);

		liftHold(repo, id);
		serve();
		notices(NOW + MIN);
		expect(readPhases()).toEqual(["raise", "clear"]);
	});

	it("sends neither for one cleared before its raise notice went", () => {
		serve();
		raisePark();
		slotWorkedAgo(5 * MIN);
		notices();
		fs.writeFileSync(path.join(repo, "fixed"), "");

		expect(holdTick(NOW + MIN)).toContain("repo hold cleared");
		notices(NOW + MIN);

		expect(readGhLog()).not.toContain("workflow run");
	});

	it("gives up a notice whose issue never reads, so its record does not stay for good", () => {
		serve();
		const { id } = raisePark();
		slotWorkedAgo(PAST_NO_WORK);
		notices();
		const routes = fs.mkdtempSync(path.join(dir, "gh-routes-"));
		vi.stubEnv(
			"WFC_GH",
			stubGhRoutes(routes, { "*": readGhAnswer(LOGGED_OUT) }).gh,
		);

		const given = notices(NOW + PAST_GIVE_UP);

		expect(given).toContain("raise notice lost");
		expect(fs.existsSync(noticeFile(id))).toBe(true);
		expect(status(NOW + PAST_GIVE_UP)).toContain("notice: raise lost");
	});
});

describe("a probe hold's notices (#3871)", () => {
	it("logs a refused dispatch, retries it next tick, and sends only one once it succeeds", () => {
		raiseProbe();
		serve({ isRefusing: true });
		expect(notices()).toContain(
			"raise notice not dispatched, the next tick retries",
		);
		expect(status()).toContain("notice: raise not sent");
		expect(readPhases()).toHaveLength(1);

		serve();
		notices(NOW + MIN);
		expect(readPhases()).toHaveLength(2);

		serve();
		notices(NOW + 2 * MIN);
		expect(readPhases()).toHaveLength(2);
	});

	it("dispatches once more where a run was lost, then reads the notice lost and sends no third", () => {
		raiseProbe();
		serve({ isRunDropped: true });
		notices();
		expect(readPhases()).toEqual(["raise"]);

		notices(NOW + MIN);
		expect(readPhases()).toEqual(["raise"]);

		notices(NOW + PAST_UNSEEN);
		expect(readPhases()).toEqual(["raise", "raise"]);

		const lost = notices(NOW + 2 * PAST_UNSEEN);
		expect(lost).toContain("raise notice lost");
		expect(readPhases()).toEqual(["raise", "raise"]);
		expect(status(NOW + 2 * PAST_UNSEEN)).toContain("notice: raise lost");
	});

	it("waits on a run still queued rather than page twice", () => {
		raiseProbe();
		serve({ isRunDropped: true });
		notices();

		serve({ isRunDropped: true, runs: [{ status: "queued" }] });
		notices(NOW + PAST_UNSEEN);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("reads a comment row that is not an object as unconfirmed, never as an unseen notice to resend", () => {
		raiseProbe();
		serve({ isRunDropped: true });
		notices();

		serve({ isRunDropped: true, isCommentTorn: true });
		const lines = notices(NOW + PAST_UNSEEN);
		expect(lines).toContain("raise notice unconfirmed");
		expect(lines).toContain("row 0 is not an object");
		expect(readPhases()).toEqual(["raise"]);
	});

	it("treats a dispatch whose gh never exited as taken, checking before any second", () => {
		raiseProbe();
		const routed = serve();
		const killed = at("gh-killed");
		fs.writeFileSync(
			killed,
			`#!/bin/sh
if [ "$1 $2" = "workflow run" ]; then printf '%s\\n' "$*" >> ${shellQuote(at("gh-log"))}; kill -TERM $$; fi
exec ${shellQuote(routed)} "$@"
`,
			{ mode: 0o755 },
		);
		vi.stubEnv("WFC_GH", killed);
		expect(notices()).toContain("gh never exited, so it may have gone");
		expect(readPhases()).toEqual(["raise"]);

		serve();
		notices(NOW + MIN);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("rolls back a dispatch that threw a null, and retries it next tick (#4192)", () => {
		raiseProbe();
		serve();
		const libs = [
			"./child-spawn.js",
			"./gh-binary.js",
			"./gh.js",
			"./repo-hold-notices.js",
		].map((l) => require.resolve(l));
		const real = cp.spawnSync;
		const spy = vi
			.spyOn(cp, "spawnSync")
			.mockImplementation(
				(
					file: string,
					args?: readonly string[],
					options?: SpawnSyncOptions,
				) => {
					// biome-ignore lint/style/useThrowOnlyError: the null throw is the case under test
					if (args?.includes("workflow") && args.includes("run")) throw null;
					return real(file, args, options);
				},
			);
		const lines: string[] = [];
		try {
			for (const lib of libs) delete require.cache[lib];
			const fresh: typeof import("./repo-hold-notices.js") = require("./repo-hold-notices.js");
			fresh.tendHoldNotices(
				[repo],
				{ agents: IDLE, isPaused: false },
				NOW,
				(l: string) => lines.push(l),
			);
		} finally {
			spy.mockRestore();
			for (const lib of libs) delete require.cache[lib];
		}
		expect(lines.join("\n")).toContain(
			"raise notice not dispatched, the next tick retries",
		);
		expect(status()).toContain("notice: raise not sent");

		notices(NOW + MIN);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("sends nothing and logs one line with the configuration unset", () => {
		writeConfig(false);
		serve();
		raiseProbe();
		const first = notices();
		const second = notices(NOW + MIN);
		expect(holdTick(NOW + 2 * MIN)).toContain("repo hold cleared: probe in");
		const third = notices(NOW + 2 * MIN);

		expect(readGhLog()).not.toContain("workflow run");
		expect((first + second + third).match(/no phone notice/g)).toHaveLength(1);
	});

	it("sends no clear after a lost raise", () => {
		raiseProbe();
		serve({ isRunDropped: true });
		notices();
		notices(NOW + PAST_UNSEEN);
		notices(NOW + 2 * PAST_UNSEEN);
		expect(holdTick(NOW + 2 * PAST_UNSEEN + MIN)).toContain(
			"repo hold cleared: probe in",
		);

		notices(NOW + 2 * PAST_UNSEEN + MIN);

		expect(readPhases()).toEqual(["raise", "raise"]);
	});

	it("sends nothing and reports a notice file that will not read", () => {
		raiseProbe();
		serve();
		notices();
		fs.writeFileSync(noticeFile("probe"), "{ torn");

		serve();
		notices(NOW + MIN);

		expect(readHolds(repo).unread.join("\n")).toContain("not its notice state");
		expect(readPhases()).toEqual(["raise"]);
		expect(status(NOW + MIN)).toContain("not its notice state");
	});

	it("retries its notice with its filing", () => {
		serve({ isFiling: false });
		breakHead();
		holdTick();
		notices();
		expect(readPhases()).toEqual([]);

		serve();
		expect(holdTick(NOW + MIN)).toContain(`filed #${ISSUE}`);
		notices(NOW + MIN);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("sends neither for one that clears with its filing never landed", () => {
		serve({ isFiling: false });
		breakHead();
		holdTick();
		notices();
		repairHead();

		expect(holdTick(NOW + MIN)).toContain("repo hold cleared: probe in");
		notices(NOW + MIN);

		expect(readGhLog()).not.toContain("workflow run");
	});
});

describe("a probe hold that comes back (#4148)", () => {
	const raiseAndTend = (now: number) => {
		raiseProbe(now);
		serve();
		return notices(now);
	};
	const clearAndTend = (now: number) => {
		serve();
		expect(holdTick(now)).toContain("repo hold cleared: probe in");
		return notices(now);
	};

	it("sends no second raise inside the cool-down, nor a clear for one withheld", () => {
		raiseAndTend(NOW);
		clearAndTend(NOW + MIN);
		expect(readPhases()).toEqual(["raise", "clear"]);

		raiseAndTend(NOW + 20 * MIN);
		clearAndTend(NOW + 21 * MIN);
		raiseAndTend(NOW + 40 * MIN);

		expect(readPhases()).toEqual(["raise", "clear"]);
	});

	it("sends one raise for a hold still open when the cool-down ends", () => {
		raiseAndTend(NOW);
		clearAndTend(NOW + MIN);
		raiseAndTend(NOW + 20 * MIN);

		serve();
		notices(NOW + MIN + PAST_COOL_DOWN);
		serve();
		notices(NOW + 2 * MIN + PAST_COOL_DOWN);

		expect(readPhases()).toEqual(["raise", "clear", "raise"]);
		clearAndTend(NOW + 3 * MIN + PAST_COOL_DOWN);
		expect(readPhases()).toEqual(["raise", "clear", "raise", "clear"]);
	});

	it("sends no second raise for one raised again over a torn record, which drops its notice file", () => {
		raiseAndTend(NOW);
		expect(fs.existsSync(noticeFile("probe"))).toBe(true);

		raiseAndTend(NOW + MIN);

		expect(fs.existsSync(noticeFile("probe"))).toBe(false);
		expect(readPhases()).toEqual(["raise"]);
	});

	it("reads a torn page record as none, logged, and sends the raise", () => {
		fs.mkdirSync(holdsDir(repo), { recursive: true });
		fs.writeFileSync(path.join(holdsDir(repo), "probe.paged"), "null");

		expect(raiseAndTend(NOW)).toContain("probe page record torn");
		expect(readPhases()).toEqual(["raise"]);
	});

	it("starts no cool-down on a refused dispatch, so a hold back inside the window still pages", () => {
		raiseProbe(NOW);
		serve({ isRefusing: true });
		notices(NOW);
		serve();
		expect(holdTick(NOW + MIN)).toContain("repo hold cleared: probe in");
		notices(NOW + MIN);

		raiseAndTend(NOW + 20 * MIN);

		expect(readPhases()).toEqual(["raise", "raise"]);
	});

	it("leaves a park hold's raise to its own rule", () => {
		raiseAndTend(NOW);
		raisePark();
		slotWorkedAgo(PAST_NO_WORK, NOW + MIN);
		serve();
		notices(NOW + MIN);

		expect(readPhases()).toEqual(["raise", "raise"]);
	});
});

it("has this host's configuration set, so the notice is on for this repo", () => {
	const root = path.join(__dirname, "..", "..");
	const declared = JSON.parse(
		fs.readFileSync(path.join(root, ".claude/workflow-core.json"), "utf8"),
	);
	const { founderNotice } = readConfig({ root, quiet: true });
	expect(founderNotice).toEqual(declared.founderNotice);
	expect(founderNotice).toEqual({
		workflow: "founder-notice.yml",
		repo: "lucmoseley/workflow-core-tracker",
		mention: "lucmoseley",
	});
});
