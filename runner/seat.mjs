import fs from "node:fs";
import path from "node:path";
import allowance from "../scripts/lib/allowance.js";
import { settleSeatTokens } from "../scripts/lib/seat-token.mts";
import probe from "../scripts/lib/usage-probe.js";

export class SeatError extends Error {}

export const seat = () => {
	const dir = process.env.CLAUDE_CONFIG_DIR;
	if (!dir)
		throw new SeatError("CLAUDE_CONFIG_DIR must name the seat the runs bill");
	return dir;
};

const POLL_MS = 60_000; // guess, #8482

function readLogin() {
	try {
		const { claudeAiOauth } = JSON.parse(
			fs.readFileSync(path.join(seat(), ".credentials.json"), "utf8"),
		);
		if (claudeAiOauth?.expiresAt) return claudeAiOauth;
	} catch (e) {
		throw new SeatError(`the seat's sign-in cannot be read: ${e.message}`, {
			cause: e,
		});
	}
	throw new SeatError("the seat is signed out");
}

export async function readAccessToken({ needMs, waitMs = 0 }) {
	const giveUpAt = Date.now() + waitMs;
	let told = false;
	while (true) {
		settleSeatTokens([seat()]);
		const o = readLogin();
		const leftMs = o.expiresAt - Date.now();
		if (o.accessToken && leftMs >= needMs) return o.accessToken;
		if (Date.now() >= giveUpAt)
			throw new SeatError(
				`the seat's token has ${Math.round(leftMs / 60_000)} min left and a run needs ${Math.round(needMs / 60_000)}`,
			);
		if (!told)
			console.error(
				`waiting for the seat's sign-in to renew: ${Math.round(leftMs / 60_000)} min left, ${Math.round(needMs / 60_000)} needed`,
			);
		told = true;
		await new Promise((r) => setTimeout(r, POLL_MS));
	}
}

export function readSignInLeftMs() {
	settleSeatTokens([seat()]);
	return readLogin().expiresAt - Date.now();
}

export async function readSeatUsage(claudeBin) {
	const { text, outcome, error } = await probe.probeUsage({
		configDir: seat(),
		claudeBin,
	});
	if (error || outcome === "timed-out")
		console.error(`the usage read failed: ${error ?? outcome}`);
	const { session, weekly_all } = allowance.readAllowance({
		configDir: seat(),
		usageText: text,
	});
	return {
		session: allowance.sizedPercent(session),
		week: allowance.sizedPercent(weekly_all),
	};
}
