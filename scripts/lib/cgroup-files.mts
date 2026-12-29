const OOM_KILL_LINE = /^oom_kill (\d+)$/m;

export function oomKillsOf(events: string): number {
	const m = OOM_KILL_LINE.exec(events);
	return m === null ? 0 : Number(m[1]);
}

export function cgroupOf(membership: string): string | null {
	const line = membership.split("\n").find((l) => l.startsWith("0::"));
	return line === undefined ? null : line.slice(3);
}
