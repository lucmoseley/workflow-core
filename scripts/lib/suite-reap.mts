import { execFileSync } from "node:child_process";
import path from "node:path";
import {
	readRunningVitestSuites,
	SUITE_MAX,
	suiteRungMb,
	WHOLE_SUITE_WORKERS,
} from "./admission.js";
import { CHILD_MAX_BUFFER } from "./child-buffer.mts";
import { readAvailableMb, readTotalMb } from "./meminfo.js";
import { clampedClause, type Reach, reachableRung } from "./suite-ladder.js";
import { writeFd } from "./write-fd.js";

const reapScript = () =>
	process.env.WFC_REAP_SCRIPT ||
	path.join(import.meta.dirname, "..", "reap-finished-sessions.js");

const reachOf = (busy: number) =>
	reachableRung(suiteRungMb(busy + WHOLE_SUITE_WORKERS), readTotalMb());

function rungName(busy: number, { rungMb: mb, ladderMb }: Reach): string {
	const workers = busy + WHOLE_SUITE_WORKERS;
	const suite = workers / WHOLE_SUITE_WORKERS;
	const clamp = clampedClause(ladderMb);
	if (suite === 1) return `the ${mb} MB one-suite rung${clamp}`;
	return Number.isInteger(suite) && suite <= SUITE_MAX
		? `the ${mb} MB rung for suite ${suite} of ${SUITE_MAX}${clamp}`
		: `the ${mb} MB rung for ${workers} vitest workers, ${busy} of them already running${clamp}`;
}

function runReapScript(): string {
	return execFileSync(process.execPath, [reapScript()], {
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
		stdio: ["ignore", "pipe", "pipe"],
	});
}

export function reapBeforeSuite({
	log = (line: string) => {
		writeFd(2, `${line}\n`);
	},
}: {
	log?: (line: string) => void;
} = {}): void {
	const running = readRunningVitestSuites();
	if (!running.ok)
		log(
			`suite reap: running suites unread (${running.error}) — judging against ${rungName(0, reachOf(0))}`,
		);
	const busy = running.ok ? running.workers : 0;
	const reach = reachOf(busy);
	const rungMb = reach.rungMb;
	const rung = rungName(busy, reach);

	const before = readAvailableMb();
	if (!before.ok) {
		log(
			`suite reap: available memory unread (${before.error}) — suite runs anyway`,
		);
		return;
	}
	if (before.mb >= rungMb) return;

	log(
		`suite reap: ${before.mb} MB available, under ${rung} — reaping finished sessions`,
	);
	let out = "";
	try {
		out = runReapScript().trim();
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		out = `reap: did not run — ${msg.split("\n")[0]}`;
	}
	if (out) log(out);

	const after = readAvailableMb();
	if (!after.ok) {
		log(`suite reap: available memory unread after the reap (${after.error})`);
		return;
	}
	if (after.mb >= rungMb) {
		log(`suite reap: ${after.mb} MB available now — above ${rung}`);
		return;
	}
	log(
		`suite reap: still ${after.mb} MB available, under ${rung} — nothing further is reapable. ` +
			"The suite runs anyway and earlyoom may kill it; wait for a working session to finish, or stop one by name.",
	);
}
