import path from "node:path";
import { readJsonl } from "./jsonl.js";

interface TracedHook {
	hook: string;
	ms: number;
	code: number;
}

export function traceTo(dir: string): {
	file: string;
	env: NodeJS.ProcessEnv;
} {
	const file = path.join(dir, "hooks.trace2.json");
	return {
		file,
		// #8155: an inherited parent sid would nest this git's own sid under it.
		env: {
			GIT_TRACE2_EVENT: file,
			GIT_TRACE2_PARENT_SID: "",
			WFC_HOOK_TRACE: file,
		},
	};
}

export function readTracedHooks(file: string): TracedHook[] {
	const started = new Map<string, string>();
	const ran: TracedHook[] = [];
	for (const e of readJsonl(file)?.rows ?? []) {
		if (typeof e.sid !== "string" || e.sid.includes("/")) continue;
		const key = `${e.sid} ${String(e.child_id)}`;
		if (
			e.event === "child_start" &&
			e.child_class === "hook" &&
			typeof e.hook_name === "string"
		)
			started.set(key, e.hook_name);
		const hook = started.get(key);
		if (e.event === "child_exit" && hook !== undefined)
			ran.push({
				hook,
				ms: Math.round(Number(e.t_rel) * 1000),
				code: Number(e.code),
			});
	}
	return ran;
}

export function hookMs(
	ran: TracedHook[],
	counts: (hook: string) => boolean,
): number | null {
	const of = ran.filter((r) => counts(r.hook));
	return of.length === 0 ? null : of.reduce((sum, r) => sum + r.ms, 0);
}
