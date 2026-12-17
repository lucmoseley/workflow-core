import { spawnSync } from "node:child_process";
import { gitleaksBin } from "./gitleaks-bin.mts";

export type SweepRefusal = "finding" | "unswept" | null;

const runSweep = (input: string, timeoutMs: number) =>
	spawnSync(gitleaksBin(), ["stdin", "--no-banner", "--log-level", "error"], {
		input,
		stdio: ["pipe", "ignore", "ignore"],
		timeout: timeoutMs,
	});

export function gitleaksRefusal(text: string, timeoutMs: number): SweepRefusal {
	let res: ReturnType<typeof runSweep>;
	try {
		res = runSweep(text, timeoutMs);
	} catch {
		return "unswept";
	}
	if (res.error) return "unswept";
	if (res.status === 0) return null;
	let probe: ReturnType<typeof runSweep>;
	try {
		probe = runSweep("", timeoutMs);
	} catch {
		return "unswept";
	}
	return probe.error || probe.status !== 0 ? "unswept" : "finding";
}
