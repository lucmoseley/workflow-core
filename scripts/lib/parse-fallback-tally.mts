import { caught } from "./caught.js";
import type { Core, LoadedCore } from "./core-contract.js";

export interface Seen {
	typed: number;
	cwd: string | null;
}
export interface Replayed {
	refusedBy: { name: string; path: string }[];
	threw: { name: string; message: string }[];
}
export type Replay = (command: string, cwd: string | null) => Replayed;

export const isCommandCore = (c: Core): c is LoadedCore =>
	!("loadFault" in c) && [c.field].flat().includes("command");

export function replayEach<C extends { name: string }>(
	cores: C[],
	pathOf: (core: C) => string | null,
): Replayed {
	const out: Replayed = { refusedBy: [], threw: [] };
	for (const core of cores) {
		try {
			const path = pathOf(core);
			if (path !== null) out.refusedBy.push({ name: core.name, path });
		} catch (e) {
			out.threw.push({ name: core.name, message: caught(e).message });
		}
	}
	return out;
}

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
		paths: string[];
	}[] = [];
	let threw = 0;
	for (const [command, { typed, cwd }] of commands) {
		const result = replay(command, cwd);
		if (result.threw.length > 0) threw++;
		for (const { name } of result.threw) bump(threwByGuard, name);
		if (result.refusedBy.length === 0) continue;
		const paths = [...new Set(result.refusedBy.map((r) => r.path))];
		for (const path of paths) bump(byPath, path);
		for (const { name } of result.refusedBy) bump(byGuard, name);
		const guards = result.refusedBy.map((r) => r.name);
		refused.push({ command, typed, guards, paths });
	}
	const distinct = commands.size;
	return {
		distinct,
		refused: refused.length,
		rate: distinct === 0 ? 0 : refused.length / distinct,
		byPath,
		byGuard,
		top: refused.sort((a, b) => b.typed - a.typed).slice(0, top),
		threw,
		threwByGuard,
	};
}
