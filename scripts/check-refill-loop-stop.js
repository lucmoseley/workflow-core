#!/usr/bin/env node

const fs = require("node:fs");
const { HOUR_MS } = require("./lib/age-text.js");
const { now: clockNow, runCheck } = require("./lib/check");
const { dataOrNull, readJson, readText } = require("./lib/file-read.js");
const { asObject } = require("./lib/json-shape.mts");
const { noop } = require("./lib/noop.js");
const hookMessage = require("./lib/hook-message");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { readFsckFailures, readFsckSeen } = require("./lib/away-fsck.mts");
const { awayFiles } = require("./lib/away-load.js");
const { isFounderNoticeHeld } = require("./lib/background-start.js");
const {
	buildOverflowStartLines,
	buildStartLabel,
} = require("./lib/overflow-notice.js");
const { pidLock } = require("./lib/pid-lock.js");
const loop = require("./lib/refill-loop.js");
const refillFiles = require("./lib/refill-files.js");
const { restartWaitOf } = require("./lib/refill-boot.js");
const {
	buildSeatName,
	buildSignInText,
	planSeatsOf,
	readDeclaredSeats,
} = require("./lib/refill-seats.js");
const { readState } = require("./lib/refill-state.js");
const {
	readBlankedAt,
	readBlankedText,
} = require("./lib/seat-credentials.mts");
const { stillLoggedOut } = require("./lib/seat-reading.js");
const { expandPastePaths, scriptPath } = require("./lib/script-path.js");

const LOGGED_OUT_REPEAT_MS = 4 * HOUR_MS; // ruling:R8640-2

/**
 * @param {string} file
 * @returns {Record<string, number>}
 */
function readSeatNamedTimes(file) {
	/** @type {Record<string, number>} */
	const seats = {};
	for (const [seat, at] of Object.entries(
		asObject(dataOrNull(readJson(file))) ?? {},
	))
		if (typeof at === "number") seats[seat] = at;
	return seats;
}

/** @param {string} file */
function readSeen(file) {
	const at = Number(dataOrNull(readText(file))?.trim() ?? 0);
	return Number.isFinite(at) ? at : 0;
}

const CHECKER = "refill-loop-stop";

const STATUS = `node ${scriptPath("refill-loop.js")} status`;

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {number|null} since
 */
function reportRestartWait(ctx, since) {
	if (since === null) return;
	const at = new Date(since).toISOString();
	const line = `the refill loop has waited since a restart at ${at} for a session listing to read`;
	ctx.warn("REFILL-LOOP-RESTART-WAIT", line, { since: at });
	ctx.sayNotice(
		`REFILL-LOOP-RESTART-WAIT — ${line}, to queue the sessions the restart killed. Until one reads, it counts them as running and resumes none; its log names each refused listing.\n` +
			`  Its status: ${STATUS}\n`,
	);
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {import("./lib/overflow-notice.js").OverflowStart|null} start
 * @param {string} seenFile
 * @returns {number|null}
 */
function reportOverflowStart(ctx, start, seenFile) {
	if (start === null || start.at <= readSeen(seenFile)) return null;
	const at = new Date(start.at).toISOString();
	const seat = buildStartLabel(start);
	ctx.warn(
		"REFILL-LOOP-OVERFLOW",
		`the refill loop began spending API credits on ${seat} at ${at}`,
		{ ...start },
	);
	ctx.sayNotice(
		`REFILL-LOOP-OVERFLOW — the refill loop began spending API credits at ${at}: its first overflow launch after a plan-seat launch, on ${seat}. Overflow launches only once every plan seat is weekly-full, and it read:\n` +
			[...buildOverflowStartLines(start), `Its status: ${STATUS}`]
				.map((l) => `  ${l}\n`)
				.join(""),
	);
	return start.at;
}

/** @returns {import("./lib/seat-reading.js").LoggedOut} */
function readBlankedSeats() {
	/** @type {Record<string, number>} */
	const blanked = {};
	for (const { dir } of planSeatsOf(readDeclaredSeats().seats)) {
		const at = readBlankedAt(dir);
		if (at !== null) blanked[dir] = at;
	}
	return blanked;
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {import("./lib/seat-reading.js").LoggedOut} loggedOut
 * @param {string} seenFile
 * @returns {Record<string, number>|null}
 */
function reportLoggedOut(ctx, loggedOut, seenFile) {
	const seen = readSeatNamedTimes(seenFile);
	const now = clockNow();
	/** @type {Record<string, number>} */
	const named = {};
	let isAnyDue = false;
	for (const [seat, since] of Object.entries(loggedOut)) {
		const last = seen[seat];
		if (
			last !== undefined &&
			last >= since &&
			now - last < LOGGED_OUT_REPEAT_MS
		) {
			named[seat] = last;
			continue;
		}
		named[seat] = now;
		isAnyDue = true;
		const name = buildSeatName(seat);
		const at = new Date(since).toISOString();
		const blanked = readBlankedText(seat);
		const why = blanked === null ? "" : `: ${blanked}`;
		ctx.warn(
			"REFILL-LOOP-LOGGED-OUT",
			`plan seat ${name} has been logged out since ${at}${why}`,
			{ seat, since: at },
		);
		ctx.sayNotice(
			`REFILL-LOOP-LOGGED-OUT — plan seat ${name} has been logged out since ${at}${why}; the refill loop launches nothing on it until it is signed in.\n` +
				[`To ${buildSignInText(seat)}.`, `Its status: ${STATUS}`]
					.map((l) => `  ${l}\n`)
					.join(""),
		);
	}
	return isAnyDue ? named : null;
}

// guess: enough of an fsck's output to name its fault, workflow-core#7758
const FSCK_LINES = 6;

/** @param {import("./lib/away-fsck.mts").FsckFailure} f */
function buildRecheckText({ recheck, unexplained }) {
	const rest =
		unexplained > 0
			? `, and ${unexplained} line(s) name no missing object`
			: "";
	if (recheck.kind === "none") return `it named no missing object${rest}`;
	if (recheck.kind === "unrun")
		return `the re-check of the ${recheck.named.length} missing object(s) it named would not run${rest}`;
	return `${recheck.missing.length} object(s) it named as missing are missing still${rest}`;
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {ReturnType<typeof awayFiles>} files
 * @param {(line: string) => void} reportDamaged
 */
function reportFsckFailures(ctx, files, reportDamaged) {
	const seen = readFsckSeen(files.fsckSeen, reportDamaged);
	const { fresh, stamp } = readFsckFailures(files.log, seen);
	for (const f of fresh) {
		ctx.warn(
			"AWAY-FSCK-FAILED",
			`the away-load runner's post-reset fsck of ${f.repo} failed at ${f.ts}`,
			{ repo: f.repo, ts: f.ts, status: f.status, recheck: f.recheck },
		);
		const out = f.out.split("\n").slice(0, FSCK_LINES);
		ctx.sayNotice(
			`AWAY-FSCK-FAILED — the away-load runner's fsck after a reset failed in ${f.repo} at ${f.ts} (exit ${f.status ?? "none"}); ${buildRecheckText(f)}. Its first lines:\n` +
				[
					...out.map((l) => `  ${l}`),
					`Re-run it: git -C ${f.repo} fsck --no-dangling`,
				]
					.map((l) => `  ${l}\n`)
					.join(""),
		);
	}
	return {
		failing: stamp,
		changed: JSON.stringify(stamp) !== JSON.stringify(seen),
	};
}

runCheck({
	name: CHECKER,
	usage: "node check-refill-loop-stop.js [--notify] [--json]",
	screenNotices: true,
	run(ctx) {
		if (
			ctx.notify &&
			isFounderNoticeHeld(CHECKER, hookMessage.readPayload()?.source)
		)
			ctx.skip("this start is not the founder's own.");
		const files = refillFiles.loopFiles();
		/** @param {string} line */
		const reportDamaged = (line) => {
			ctx.warn("REFILL-LOOP-FILE-DAMAGED", line);
			ctx.sayNotice(`REFILL-LOOP-FILE-DAMAGED — ${line}.`);
		};
		const state = readState(reportDamaged);
		const { stopped, overflowStart, loggedOut } = state;
		const running = pidLock(files.pid, "refill-loop.js").holder() !== null;
		const seen = readSeen(files.stopSeen);
		const fresh =
			stopped !== null &&
			stopped.reason === "control-damaged" &&
			stopped.at > seen;
		const control = refillFiles.readControlFile(
			running || fresh ? noop : reportDamaged,
		);
		if (fresh) {
			const at = new Date(stopped.at).toISOString();
			const restarted = loop.isRestartedSince(control, stopped.at);
			const since = restarted
				? " It has been started again since."
				: " Running sessions finish; nothing new launches.";
			const lines = [
				...(restarted
					? []
					: [
							`Restart it: node ${expandPastePaths("{script:refill-loop.js}", "")} start`,
						]),
				`Its status: ${STATUS}`,
			];
			ctx.warn(
				"REFILL-LOOP-STOPPED",
				`the refill loop stopped on a damaged control file at ${at}`,
				{ reason: stopped.reason, at, detail: stopped.detail },
			);
			ctx.sayNotice(
				`REFILL-LOOP-STOPPED — the refill loop stopped on a damaged control file at ${at}: ${stopped.detail}.${since}\n` +
					lines.map((l) => `  ${l}\n`).join(""),
			);
		}
		if (running) reportRestartWait(ctx, restartWaitOf(state, clockNow()));
		const overflowAt = reportOverflowStart(
			ctx,
			overflowStart,
			files.overflowSeen,
		);
		const loggedOutReported = reportLoggedOut(
			ctx,
			{ ...readBlankedSeats(), ...stillLoggedOut(loggedOut) },
			files.loggedOutNamed,
		);
		const away = awayFiles();
		const fsck = reportFsckFailures(ctx, away, reportDamaged);
		return {
			afterReport() {
				if (!ctx.notify) return;
				if (fresh) fs.writeFileSync(files.stopSeen, `${stopped.at}\n`);
				if (overflowAt !== null)
					fs.writeFileSync(files.overflowSeen, `${overflowAt}\n`);
				if (loggedOutReported !== null)
					writeFileAtomic(
						files.loggedOutNamed,
						`${JSON.stringify(loggedOutReported)}\n`,
					);
				if (fsck.changed)
					writeFileAtomic(away.fsckSeen, `${JSON.stringify(fsck.failing)}\n`, {
						mkdir: true,
					});
			},
			okLine:
				"no refill loop stop, pause, overflow start, logged-out seat, restart wait or failed away-load fsck to name.",
			noun: "refill loop stop(s), pause(s), overflow start(s), logged-out seat(s), restart wait(s), failed away-load fsck(s) or damaged file(s)",
			data: { stopped, overflowStart, loggedOut, fsckFailing: fsck.failing },
		};
	},
});
