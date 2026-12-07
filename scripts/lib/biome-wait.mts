import { chargeMb } from "./launch-charge.js";
import { type MbResult, readAvailableMb, readTotalMb } from "./meminfo.js";
import { clampedClause, reachableRung, rungMb } from "./suite-ladder.js";
import {
	isBiomeWrapperLine,
	readQueuesClimbMb,
	readStartTimeOf,
} from "./suite-queue.js";

// guess, #7304
const BIOME_WAIT_MS = 60 * 1000;
// guess, #7304
const BIOME_POLL_MS = 1000;

interface Row {
	pid: number;
	args: string;
}

interface WaitPorts {
	self?: { pid: number; startTime: (pid: number) => number };
	climbMb?: (uncharged: (row: Row) => boolean) => number;
	memory?: () => MbResult;
	totalMb?: () => number | null;
	timeoutMs?: number;
	pollMs?: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	onWait: (line: string) => void;
	retry: string;
}

function biomeWaitMs(): number {
	const raw = process.env.WFC_BIOME_WAIT_MS?.trim();
	const lowered = raw ? Number(raw) : Number.NaN;
	return Number.isFinite(lowered) && lowered >= 0
		? Math.min(lowered, BIOME_WAIT_MS)
		: BIOME_WAIT_MS;
}

function buildUnchargedPeer({
	pid: self,
	startTime,
}: NonNullable<WaitPorts["self"]>): (row: Row) => boolean {
	const selfStart = startTime(self);
	return ({ pid, args }) => {
		if (!isBiomeWrapperLine(args)) return false;
		if (pid === self) return true;
		const start = startTime(pid);
		return start > selfStart || (start === selfStart && pid > self);
	};
}

export async function awaitBiomeRoom({
	self = { pid: process.pid, startTime: readStartTimeOf },
	climbMb = (uncharged) => readQueuesClimbMb("all", { uncharged }),
	memory = readAvailableMb,
	totalMb = readTotalMb,
	timeoutMs = biomeWaitMs(),
	pollMs = BIOME_POLL_MS,
	now = Date.now,
	sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	onWait,
	retry,
}: WaitPorts): Promise<{ ok: true } | { ok: false; reason: string }> {
	const reach = reachableRung(rungMb(chargeMb({ kind: "biome" })), totalMb());
	const uncharged = buildUnchargedPeer(self);
	const startedAt = now();
	let said = false;
	while (true) {
		const mem = memory();
		if (!mem.ok) {
			onWait(
				`launching Biome unwaited: MemAvailable would not read (${mem.error})`,
			);
			return { ok: true };
		}
		const climb = climbMb(uncharged);
		if (mem.mb - climb >= reach.rungMb) return { ok: true };
		const short = `${mem.mb} MB available${climb > 0 ? `, less ${climb} MB other launches have yet to draw,` : ""} against Biome's ~${reach.rungMb} MB rung${clampedClause(reach.ladderMb)}`;
		const waitedMs = now() - startedAt;
		if (waitedMs >= timeoutMs)
			return {
				ok: false,
				reason: `waited ${Math.round(waitedMs / 1000)} s for memory and Biome never launched: ${short}; this is machine load, ${retry}`,
			};
		if (!said) {
			onWait(
				`waiting up to ${Math.round(timeoutMs / 1000)} s to launch Biome: ${short}`,
			);
			said = true;
		}
		await sleep(Math.min(pollMs, timeoutMs - waitedMs));
	}
}
