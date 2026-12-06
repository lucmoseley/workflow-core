const MAY_FALL_BACK = /[\n`]|\\n/;

export interface Seen {
	typed: number;
	cwd: string | null;
}
export interface Replayed {
	refusedBy: { name: string; path: string }[];
	threw: { name: string; message: string }[];
}
export type Replay = (command: string, cwd: string | null) => Replayed;

const bump = (counts: Record<string, number>, key: string) => {
	counts[key] = (counts[key] ?? 0) + 1;
};

export function measure(
	commands: Map<string, Seen>,
	replay: Replay,
	top: number,
) {
	const byPath: Record<string, number> = {};
	const byGuard: Record<string, number> = {};
	const threwByGuard: Record<string, number> = {};
	const refused: {
		command: string;
		typed: number;
		guards: string[];
		path: string;
	}[] = [];
	let replayed = 0;
	let threw = 0;
	for (const [command, { typed, cwd }] of commands) {
		if (!MAY_FALL_BACK.test(command)) continue;
		replayed++;
		const result = replay(command, cwd);
		if (result.threw.length > 0) threw++;
		for (const { name } of result.threw) bump(threwByGuard, name);
		const [first] = result.refusedBy;
		if (first === undefined) continue;
		bump(byPath, first.path);
		for (const { name } of result.refusedBy) bump(byGuard, name);
		const guards = result.refusedBy.map((r) => r.name);
		refused.push({ command, typed, guards, path: first.path });
	}
	const distinct = commands.size;
	return {
		distinct,
		replayed,
		refused: refused.length,
		rate: distinct === 0 ? 0 : refused.length / distinct,
		byPath,
		byGuard,
		top: refused.sort((a, b) => b.typed - a.typed).slice(0, top),
		threw,
		threwByGuard,
	};
}
