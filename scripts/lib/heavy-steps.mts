import { descendantsPssKb } from "./descendants-pss-kb.js";

export interface HeavyStep {
	name: string;
	command: string;
	peakMb: number;
}

export interface RunningStep {
	pid: string;
	name: string;
	peakMb: number;
	drawn: boolean;
}

interface Listed {
	pids?: Map<string, number>;
	cwds?: Map<string, string>;
	terminal?: Set<string>;
}

interface Scan {
	argsOf: Map<string, string>;
	children: Map<string, string[]>;
	stopPids: Set<string>;
	stepsOf: (cwd: string) => HeavyStep[];
	selfId: string | null;
}

export function runningHeavySteps(
	{ pids, cwds, terminal }: Listed,
	{ argsOf, children, stopPids, stepsOf, selfId }: Scan,
): RunningStep[] {
	const running: RunningStep[] = [];
	for (const [id, pid] of pids ?? []) {
		const steps = stepsOf(cwds?.get(id) ?? "").map((s) => ({
			...s,
			re: new RegExp(s.command),
		}));
		if (steps.length === 0) continue;
		const drawn = id !== selfId && !terminal?.has(id);
		for (const { pid: p, step } of topmostMatches(String(pid), steps, {
			argsOf,
			children,
			stopPids,
		}))
			running.push({ pid: p, name: step.name, peakMb: step.peakMb, drawn });
	}
	return running;
}

function topmostMatches<S extends { re: RegExp }>(
	root: string,
	steps: S[],
	{
		argsOf,
		children,
		stopPids,
	}: Pick<Scan, "argsOf" | "children" | "stopPids">,
): { pid: string; step: S }[] {
	const matches: { pid: string; step: S }[] = [];
	const queue = [...(children.get(root) ?? [])];
	for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
		if (stopPids.has(p)) continue;
		const args = argsOf.get(p) ?? "";
		const step = steps.find((s) => s.re.test(args)); // ruling:R8192-1
		if (step) matches.push({ pid: p, step });
		else queue.push(...(children.get(p) ?? []));
	}
	return matches;
}

export function heavyStepChargeMb(
	step: RunningStep,
	{
		pssKbOf,
		children,
		stopPids,
	}: {
		pssKbOf: (pid: string) => number | null;
		children: Map<string, string[]>;
		stopPids: Set<string>;
	},
): number {
	if (step.drawn) return step.peakMb;
	const treeKb =
		(pssKbOf(step.pid) ?? 0) +
		descendantsPssKb(step.pid, { children, stopPids, pssKbOf }, []);
	return Math.max(0, step.peakMb - Math.floor(treeKb / 1024));
}
