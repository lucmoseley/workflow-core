#!/usr/bin/env node
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnRaw } = require("./lib/child-spawn.js");
const { childFailure, childVerdict } = require("./lib/child-failure.js");
const { citedIssues } = require("./lib/cited-issues.js");
const { now } = require("./lib/clock.js");
const {
	CliExit,
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const {
	concurrencyFiles,
	readMinuteLines,
	readTicks,
	tickLimb,
} = require("./lib/concurrency.js");
const { gh, parseErrLine, SEARCH_CAP } = require("./lib/gh.js");
const { gitOrNull } = require("./lib/git.js");
const { hostRoot } = require("./lib/host-root.js");
const {
	jobDirPath,
	jobStorePath,
	readJobRecordAt,
} = require("./lib/job-paths.js");
const { caught } = require("./lib/caught.js");
const { asObject } = require("./lib/json-shape.mts");
const { parseJsonl, readJsonl } = require("./lib/jsonl.js");
const { pythonBin } = require("./lib/python-bin.js");
const { queueExitLogPath } = require("./lib/queue-exit-log.js");
const { scriptPath } = require("./lib/script-path.js");
const { seatsFrom } = require("./lib/seat-args.js");
const { readLogs, waitSpans } = require("./lib/suite-queue-replay.js");
const {
	LIMBS,
	MARGINAL_FROM_SESSIONS,
	THIN_HOURS,
	readout,
} = require("./lib/throughput-readout.js");
const { parseWindow } = require("./lib/window-arg.js");
const { resolveKey } = require("./lib/workflow-core-config.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("throughput-readout.js")} --since <time> [--until <time>] [options]
  --since, --until      the window [since, until): an RFC 3339 time with its
                        offset, a date (00:00 UTC) or <N>d; --until defaults to now
  --era <label>=<time>  split the bands where a change landed; repeatable
  --json                print the bands as JSON
  --owner <login>       whose repos' closes count (default: the tracker's owner)
  --checkout <owner/repo>=<dir>
                        a checkout whose commits cite that tracker's issues,
                        for reverts and commits per close; repeatable
                        (default: this checkout, for its tracker)
  --markers <dir>       the marker stores (default: the canonical checkout's)
  --config-dir <dir>    a seat whose job records to read; repeatable
                        (default: every seat)`;

const DAY_MS = 864e5;

// #5196 guess
const COMMIT_LOOKBACK_MS = 30 * DAY_MS;
// #5196 measured a day of every seat scanned in ~1 min at load 6
const DENSE_TIMEOUT_MS = 60 * 60_000;
const REVERTS = /This reverts commit ([0-9a-f]{40})/;
const REVERT_SUBJECT = /^Revert "(.+)"$/;

/** @param {string} spec */
function parsePair(spec) {
	const i = spec.lastIndexOf("=");
	return i < 1 || i === spec.length - 1
		? null
		: { left: spec.slice(0, i), right: spec.slice(i + 1) };
}

/**
 * @param {number} since
 * @param {number} until
 */
function daysOf(since, until) {
	const out = [];
	for (
		let d = Date.parse(
			`${new Date(since).toISOString().slice(0, 10)}T00:00:00Z`,
		);
		d < until;
		d += DAY_MS
	)
		out.push(new Date(d).toISOString().slice(0, 10));
	return out;
}

/**
 * @param {string} owner
 * @param {string} date
 * @returns {{ day: import("./lib/throughput-readout.js").DayRow, closes: import("./lib/throughput-readout.js").CloseRow[] }}
 */
function fetchDay(owner, date) {
	/** @type {unknown} */
	let rows;
	try {
		rows = JSON.parse(
			gh([
				"search",
				"issues",
				"reason:completed",
				"--owner",
				owner,
				"--state",
				"closed",
				"--closed",
				date,
				"--limit",
				String(SEARCH_CAP),
				"--json",
				"number,repository,closedAt",
			]),
		);
	} catch (e) {
		return {
			day: { date, state: "failed", why: parseErrLine(e) },
			closes: [],
		};
	}
	if (!Array.isArray(rows))
		return {
			day: { date, state: "failed", why: "gh printed no list of issues" },
			closes: [],
		};
	if (rows.length >= SEARCH_CAP)
		return { day: { date, state: "truncated" }, closes: [] };
	const closes = rows.flatMap(parseCloseRow);
	if (closes.length < rows.length)
		return {
			day: {
				date,
				state: "failed",
				why: `${rows.length - closes.length} issue(s) lacked a repository, number or close time`,
			},
			closes: [],
		};
	return { day: { date, state: "read" }, closes };
}

/**
 * @param {unknown} r
 * @returns {import("./lib/throughput-readout.js").CloseRow[]}
 */
function parseCloseRow(r) {
	if (typeof r !== "object" || r === null) return [];
	const { number, closedAt, repository } =
		/** @type {Record<string, unknown>} */ (r);
	const repo =
		typeof repository === "object" && repository !== null
			? /** @type {Record<string, unknown>} */ (repository).nameWithOwner
			: undefined;
	const t = typeof closedAt === "string" ? Date.parse(closedAt) : Number.NaN;
	if (typeof number !== "number" || typeof repo !== "string" || Number.isNaN(t))
		return [];
	return [{ repo, number, closedAt: t, reason: "COMPLETED" }];
}

/**
 * @param {string} repo
 * @param {string} dir
 * @param {number} from
 * @returns {import("./lib/throughput-readout.js").CommitRow[] | null}
 */
function readCommits(repo, dir, from) {
	const branch =
		gitOrNull(["rev-parse", "--abbrev-ref", "origin/HEAD"], {
			cwd: dir,
		})?.trim() || "HEAD";
	const out = gitOrNull(
		[
			"log",
			`--since=${new Date(from).toISOString()}`,
			"--topo-order",
			"--format=%x1e%H%x1f%cI%x1f%B",
			branch,
		],
		{ cwd: dir },
	);
	if (out === null) return null;
	return out
		.split("\x1e")
		.filter((x) => x.trim())
		.map((x, i, all) => {
			const [sha = "", at = "", message = ""] = x.split("\x1f");
			const subject = message.split("\n", 1)[0] ?? "";
			return {
				repo,
				sha: sha.trim(),
				t: Date.parse(at),
				seq: all.length - 1 - i,
				subject,
				cites: [...citedIssues(message)],
				reverts: REVERTS.exec(message)?.[1] ?? null,
				revertsSubject: REVERT_SUBJECT.exec(subject)?.[1] ?? null,
			};
		});
}

/**
 * @param {string[]} seats
 * @param {number} since
 */
function readJobs(seats, since) {
	let read = false;
	/** @type {import("./lib/throughput-readout.js").JobRow[]} */
	const out = [];
	for (const seat of seats) {
		let ids;
		try {
			ids = fs.readdirSync(jobStorePath(seat));
		} catch {
			continue;
		}
		read = true;
		for (const id of ids) {
			const row = readJobRow(seat, id);
			if (row && row.en >= since) out.push(row);
		}
	}
	return read ? out : null;
}

/**
 * @param {string} seat
 * @param {string} id
 * @returns {import("./lib/throughput-readout.js").JobRow | null}
 */
function readJobRow(seat, id) {
	const r = readJobRecordAt(jobDirPath(seat, id));
	const data = r.state === "read" ? asObject(r.data) : null;
	if (!data) return null;
	const st = Date.parse(String(data.createdAt));
	const en = Date.parse(String(data.firstTerminalAt ?? data.updatedAt));
	if (Number.isNaN(st) || Number.isNaN(en)) return null;
	const { template } = data;
	return {
		id,
		template: typeof template === "string" ? template : null,
		st,
		en,
	};
}

/**
 * @param {number} since
 * @param {number} until
 */
function readTranscripts(since, until) {
	const r = spawnRaw(
		pythonBin(),
		[
			path.join(__dirname, "dense_minute.py"),
			"--since",
			new Date(since).toISOString(),
			"--until",
			new Date(until).toISOString(),
		],
		{ timeout: DENSE_TIMEOUT_MS },
	);
	if (r.status !== 0)
		return { rows: null, why: childFailure(childVerdict(r)) || "no output" };
	const rows = parseJsonl(r.stdout).rows.map((m) => ({
		t: Date.parse(String(m.minute)),
		bash: Array.isArray(m.bash_s)
			? m.bash_s.filter((/** @type {unknown} */ x) => typeof x === "number")
			: [],
		hto: typeof m.hto === "number" ? m.hto : 0,
	}));
	return { rows, why: null };
}

function readAdmissionRecords() {
	const { ticks, unreadable } = readTicks();
	return {
		minutes:
			readMinuteLines()?.map((m) => ({
				t: Date.parse(String(m.ts)),
				load1: typeof m.load1 === "number" ? m.load1 : null,
				sessions: typeof m.sessions === "number" ? m.sessions : null,
			})) ?? null,
		ticks:
			unreadable.length > 0
				? null
				: ticks.map((t) => ({
						t: Date.parse(t.at),
						live: t.live ?? null,
						limit: t.binding?.limit ?? null,
						limb: tickLimb(t),
					})),
	};
}

/**
 * @param {string} markers
 * @param {number} since
 * @param {number} until
 */
function readQueue(markers, since, until) {
	let logs;
	try {
		logs = readLogs({
			markers,
			memwatch: [],
			minuteLog: concurrencyFiles().minutes,
			since,
			until,
		});
	} catch (e) {
		const { code } = caught(e);
		if (!code) throw e;
		return {
			spans: null,
			why: `a log the queue replay reads would not read (${code})`,
		};
	}
	if (logs.unread.absent.some((f) => f.endsWith(".suite-queue-exits.jsonl")))
		return { spans: null, why: "the queue-exit log is absent" };
	return { spans: waitSpans(logs, { since, until }), why: null };
}

/** @param {number | null} x @param {number} [dp] */
const num = (x, dp = 2) => (x === null ? "—" : x.toFixed(dp));
/** @param {number | null} x */
const pct = (x) => (x === null ? "—" : `${(x * 100).toFixed(0)}%`);

/**
 * @param {string} title
 * @param {import("./lib/throughput-readout.js").Band[]} bands
 */
function renderBands(title, bands) {
	const head = [
		"band",
		"hours",
		"closes/h",
		"per sess-h",
		"reverted",
		"commits/close",
		"queued",
		"bash p50 s",
		"hto/h",
		`limb ${LIMBS.join("/")}`,
		"hand/dispatched h",
	];
	const lines = [];
	for (const era of [...new Set(bands.map((b) => b.era))]) {
		lines.push(`${title} — era ${era}`, `  ${head.join(" | ")}`);
		for (const b of bands.filter((x) => x.era === era))
			lines.push(
				`  ${[
					b.band + (b.thin ? " (thin)" : ""),
					num(b.hours, 1),
					num(b.closesPerHour),
					num(b.closesPerSessionHour),
					`${b.reverted} (${pct(b.revertRate)})`,
					num(b.commitsPerClose, 1),
					pct(b.queueShare),
					num(b.bashMedianS),
					num(b.refusalsPerHour),
					b.limbShare
						? LIMBS.map((l) => pct(b.limbShare?.[l] ?? 0)).join("/")
						: "—",
					`${num(b.handOpenedHours, 1)}/${num(b.dispatchedHours, 1)}`,
				].join(" | ")}`,
			);
	}
	return lines;
}

/** @param {import("./lib/throughput-readout.js").Readout} r */
function render(r) {
	const out = [
		`Throughput readout, ${r.since} to ${r.until} UTC — a reading, never a target (#3212).`,
		`Closes are COMPLETED only, reverted closes subtracted. A band under ${THIN_HOURS} hours is thin and states no plateau.`,
		"",
		...renderBands("By sessions", r.sessions),
		"",
		...renderBands("By load1", r.load),
		"",
	];
	for (const p of r.plateau)
		out.push(
			p.none
				? `Plateau, era ${p.era}: none stated — ${p.none}.`
				: `Plateau, era ${p.era}: closes per hour peak at ${p.peak} sessions; the fewest sessions whose interval reaches it: ${p.from}.`,
		);
	for (const m of r.marginalQueueWait)
		out.push(
			m.slope === null
				? `Marginal queue wait, era ${m.era}: none — ${m.none}.`
				: `Marginal queue wait, era ${m.era}: ${num(m.slope)} queued min/h per added session, 95% [${num(m.ci?.[0] ?? null)}, ${num(m.ci?.[1] ?? null)}], over ${m.hours} hour(s) at ${MARGINAL_FROM_SESSIONS}+ sessions${m.thin ? `, thin: under ${THIN_HOURS} hours, no plateau read from it` : ""}.`,
		);
	for (const x of r.lacking)
		out.push(`Lacking — ${x.source}: ${num(x.hours, 1)} h, ${x.why}.`);
	if (r.truncatedDays.length > 0)
		out.push(
			`Truncated — ${r.truncatedDays.join(", ")} hit the ${SEARCH_CAP}-result search cap; their closes are not counted.`,
		);
	for (const d of r.failedDays)
		out.push(`Unread — closes on ${d.date}: ${d.why}`);
	for (const c of r.commitsUnread)
		out.push(
			`No commit log — ${c.repo}: ${c.closes} close(s) left out of reverts and commits per close; pass --checkout.`,
		);
	return out.join("\n");
}

/**
 * @typedef {{ since: number, until: number, json: boolean,
 *   eras: { label: string, from: number }[], owner: string,
 *   checkouts: { repo: string, dir: string }[], markers: string,
 *   seats: string[] }} Options
 */

/**
 * @template T
 * @param {string[] | undefined} specs
 * @param {(p: { left: string, right: string }) => T | null} check
 * @param {string} shape
 * @returns {T[] | InstanceType<typeof CliExit>}
 */
function parsePairs(specs, check, shape) {
	const out = [];
	for (const spec of specs ?? []) {
		const p = parsePair(spec);
		const v = p && check(p);
		if (v === null) return usageRefusal(USAGE, `${spec} is not ${shape}`);
		out.push(v);
	}
	return out;
}

/**
 * @param {Record<string, string | true>} flags
 * @param {{ repo: string, dir: string }[]} checkouts
 * @returns {{ owner: string, markers: string } | InstanceType<typeof CliExit>}
 */
function homeOf(flags, checkouts) {
	const root = hostRoot();
	const given = flagValue(flags, "--owner");
	const tracker =
		checkouts.length > 0 && given ? null : resolveKey("tracker", { root });
	if (checkouts.length === 0 && typeof tracker === "string")
		checkouts.push({ repo: tracker, dir: root });
	const owner =
		given ?? (typeof tracker === "string" ? tracker.split("/")[0] : undefined);
	if (!owner)
		return usageRefusal(USAGE, "no tracker resolves an owner; pass --owner");
	const named = flagValue(flags, "--markers");
	const exitLog = named ? null : queueExitLogPath(root);
	const markers = named ?? (exitLog && path.dirname(exitLog));
	if (!markers)
		return usageRefusal(
			USAGE,
			"git names no canonical checkout; pass --markers",
		);
	return { owner, markers };
}

/**
 * @param {string[]} argv
 * @returns {Options | 0 | 2}
 */
function readArgs(argv) {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		flags: {
			"--since": "value",
			"--until": "value",
			"--era": "list",
			"--json": "boolean",
			"--owner": "value",
			"--checkout": "list",
			"--markers": "value",
			"--config-dir": "list",
		},
	});
	if (typeof parsed === "number") return parsed;
	const { flags, lists } = parsed;
	const at = now();
	const sinceFlag = flagValue(flags, "--since");
	if (sinceFlag === undefined)
		return printExit(usageRefusal(USAGE, "--since is required"));
	const w = parseWindow({
		since: sinceFlag,
		until: flagValue(flags, "--until"),
		now: at,
	});
	if (typeof w === "string") return printExit(usageRefusal(USAGE, w));
	const eras = parsePairs(
		lists["--era"],
		(p) => {
			const e = parseWindow({ until: p.right, now: at });
			return typeof e === "string" ? null : { label: p.left, from: e.until };
		},
		"<label>=<time>",
	);
	if (eras instanceof CliExit) return printExit(eras);
	const checkouts = parsePairs(
		lists["--checkout"],
		(p) => (p.left.includes("/") ? { repo: p.left, dir: p.right } : null),
		"<owner/repo>=<dir>",
	);
	if (checkouts instanceof CliExit) return printExit(checkouts);
	const home = homeOf(flags, checkouts);
	if (home instanceof CliExit) return printExit(home);
	return {
		since: /** @type {number} */ (w.since),
		until: w.until,
		json: flags["--json"] === true,
		eras,
		...home,
		checkouts,
		seats: seatsFrom(lists["--config-dir"]),
	};
}

/**
 * @param {string} markers
 * @returns {string[] | null}
 */
function readDispatched(markers) {
	let read;
	try {
		read = readJsonl(path.join(markers, ".pick-next", "dispatched.jsonl"));
	} catch {
		return null;
	}
	return (read?.rows ?? []).flatMap((x) =>
		typeof x.jobId === "string" ? [x.jobId] : [],
	);
}

/** @param {Options} o */
function readRecords(o) {
	const fetched = daysOf(o.since, o.until).map((d) => fetchDay(o.owner, d));
	/** @type {import("./lib/throughput-readout.js").CommitRow[]} */
	const commits = [];
	const logRepos = [];
	for (const c of o.checkouts) {
		const rows = readCommits(c.repo, c.dir, o.since - COMMIT_LOOKBACK_MS);
		if (!rows) continue;
		commits.push(...rows);
		logRepos.push(c.repo);
	}
	const transcripts = readTranscripts(o.since, o.until);
	const queue = readQueue(o.markers, o.since, o.until);
	/** @type {import("./lib/throughput-readout.js").Records} */
	const records = {
		since: o.since,
		until: o.until,
		cores: os.cpus().length,
		eras: o.eras,
		...readAdmissionRecords(),
		closes: fetched.flatMap((f) => f.closes),
		days: fetched.map((f) => f.day),
		commits,
		logRepos,
		queue: queue.spans,
		transcripts: transcripts.rows,
		jobs: readJobs(o.seats, o.since),
		dispatched: readDispatched(o.markers),
	};
	if (queue.why) records.queueWhy = queue.why;
	if (transcripts.why)
		records.transcriptsWhy = `dense_minute.py gave no per-minute output: ${transcripts.why}`;
	return records;
}

/** @returns {0 | 2} */
function main() {
	const o = readArgs(process.argv.slice(2));
	if (typeof o === "number") return o;
	const r = readout(readRecords(o));

	writeFd(1, `${o.json ? JSON.stringify(r, null, "\t") : render(r)}\n`);
	return 0;
}

module.exports = { main };

if (require.main === module) process.exitCode = main();
