import { descendantsPssKb } from "./descendants-pss-kb.js";

export interface HeavyStep {
	name: string;
	command: string;
	peakMb: number;
	group?: string;
}

export interface RunningStep {
	pid: string;
	name: string;
	peakMb: number;
	group?: string;
	drawn: boolean;
}

interface HeavyStepHold {
	group?: string;
	steps: RunningStep[];
	mb: number;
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
	largePids?: Set<string>;
	stepsOf: (cwd: string) => HeavyStep[];
	selfId: string | null;
}

export function runningHeavySteps(
	{ pids, cwds, terminal }: Listed,
	{ argsOf, children, stopPids, largePids, stepsOf, selfId }: Scan,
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
			largePids,
		}))
			running.push({
				pid: p,
				name: step.name,
				peakMb: step.peakMb,
				group: step.group,
				drawn,
			});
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
		largePids,
	}: Pick<Scan, "argsOf" | "children" | "stopPids" | "largePids">,
): { pid: string; step: S }[] {
	const matches: { pid: string; step: S }[] = [];
	const queue = [...(children.get(root) ?? [])];
	for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
		if (stopPids.has(p)) continue;
		const args = argsOf.get(p) ?? "";
		const step = steps.find((s) => s.re.test(args)); // ruling:R8192-1
		if (step && !holdsAny(p, children, largePids))
			matches.push({ pid: p, step });
		else queue.push(...(children.get(p) ?? []));
	}
	return matches;
}

function holdsAny(
	root: string,
	children: Map<string, string[]>,
	pids: Set<string> | undefined,
): boolean {
	if (!pids?.size) return false;
	const queue = [root];
	for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
		if (pids.has(p)) return true;
		queue.push(...(children.get(p) ?? []));
	}
	return false;
}

interface PssTree {
	pssKbOf: (pid: string) => number | null;
	children: Map<string, string[]>;
	stopPids: Set<string>;
}

export function heavyStepHolds(
	running: RunningStep[],
	tree: PssTree,
): HeavyStepHold[] {
	const holds: { group?: string; steps: RunningStep[] }[] = [];
	const byGroup = new Map<string, RunningStep[]>();
	for (const step of running) {
		if (step.group === undefined) {
			holds.push({ steps: [step] });
			continue;
		}
		const shared = byGroup.get(step.group);
		if (shared) shared.push(step);
		else {
			const steps = [step];
			byGroup.set(step.group, steps);
			holds.push({ group: step.group, steps });
		}
	}
	return holds.map(({ group, steps }) => ({
		group,
		steps,
		mb: Math.max(
			0,
			Math.max(...steps.map((s) => s.peakMb)) -
				steps.reduce((sum, s) => sum + undrawnTreeMb(s, tree), 0),
		), // ruling:R8340-1
	}));
}

function undrawnTreeMb(step: RunningStep, tree: PssTree): number {
	if (step.drawn) return 0;
	const treeKb =
		(tree.pssKbOf(step.pid) ?? 0) + descendantsPssKb(step.pid, tree, []);
	return Math.floor(treeKb / 1024);
}
