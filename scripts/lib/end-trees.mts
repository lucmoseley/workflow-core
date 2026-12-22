import { caught } from "./caught.js";
import { listDescendants } from "./list-descendants.mts";
import { REAL_PROC } from "./proc-root.mts";
import { readProcTable } from "./proc-table.js";
import { sleepSync } from "./sleep-sync.mts";

// guess, workflow-core#8309
const POLL_MS = 20;
const ONCE_TO_RECORD_ONCE_TO_EXIT = ["SIGTERM", "SIGHUP"] as const;

function signal(pid: number, name: NodeJS.Signals) {
	try {
		process.kill(pid, name);
	} catch (e) {
		if (caught(e).code !== "ESRCH") throw e;
	}
}

function readTrees(roots: number[], known: Set<number>): number[] {
	const procs = readProcTable(REAL_PROC)?.procs;
	if (!procs) return roots;
	const children = new Map<string, string[]>();
	for (const { pid, ppid } of procs.values())
		children.set(String(ppid), [
			...(children.get(String(ppid)) ?? []),
			String(pid),
		]);
	const under = roots.flatMap((root) =>
		listDescendants(String(root), children).map(Number),
	);
	return [...new Set([...roots, ...under, ...known])].filter((pid) =>
		procs.has(pid),
	);
}

export function endTrees(roots: number[], graceMs: number) {
	const asked = new Set<number>();
	const until = performance.now() + graceMs;
	let alive = roots.length === 0 ? [] : readTrees(roots, asked);
	while (alive.length > 0 && performance.now() < until) {
		for (const pid of alive.filter((p) => !asked.has(p))) {
			for (const name of ONCE_TO_RECORD_ONCE_TO_EXIT) signal(pid, name);
			asked.add(pid);
		}
		sleepSync(POLL_MS);
		alive = readTrees(roots, asked);
	}
	for (const pid of alive) signal(pid, "SIGKILL");
}
