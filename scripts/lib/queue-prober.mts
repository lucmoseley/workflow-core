import { spawnSync } from "node:child_process";
import path from "node:path";
import { SelectionFailed } from "./changed-selection.js";
import { CHILD_MAX_BUFFER } from "./child-buffer.mts";
import { asObject } from "./json-shape.mts";
import type { LaunchRoute } from "./launch-route.js";

export interface ProbeRequestOptions {
	launch?: Record<string, unknown>;
	root?: string;
	sessionId?: string;
}

export interface Prober<O, L> {
	probe: (route: LaunchRoute, options: O) => L;
	emptied: (route: LaunchRoute, options: O) => string | null;
}

const QUEUE_PROBE = path.join(import.meta.dirname, "..", "queue-probe.mts");

const parseReply = (text: string): Record<string, unknown> | null => {
	try {
		const reply: unknown = JSON.parse(text);
		return asObject(reply);
	} catch {
		return null;
	}
};

// #7328
export function childProber<O extends ProbeRequestOptions, L>({
	onFailure,
	script = QUEUE_PROBE,
}: {
	onFailure: (route: LaunchRoute, options: O, error: unknown) => L;
	script?: string;
}): Prober<O, L> {
	const ask = (
		mode: "probe" | "emptied",
		route: LaunchRoute,
		options: O,
	): unknown => {
		const result = spawnSync(process.execPath, [script], {
			input: JSON.stringify({
				mode,
				route,
				launch: options.launch ?? {},
				root: options.root ?? null,
				sessionId: options.sessionId ?? null,
			}),
			stdio: ["pipe", "inherit", "inherit", "pipe"],
			maxBuffer: CHILD_MAX_BUFFER,
		});
		if (result.error) throw result.error;
		const reply = parseReply(String(result.output?.[3] ?? ""));
		if (!reply)
			throw new Error(
				`the probe child exited ${String(result.status ?? result.signal)} without an answer`,
			);
		if (typeof reply.selectionFailed === "string")
			throw new SelectionFailed(reply.selectionFailed);
		if (typeof reply.error === "string") throw new Error(reply.error);
		return reply.value;
	};
	return {
		probe: (route, options) => {
			try {
				return ask("probe", route, options) as L;
			} catch (error) {
				if (error instanceof SelectionFailed) throw error;
				return onFailure(route, options, error);
			}
		},
		emptied: (route, options) => {
			const value = ask("emptied", route, options);
			return typeof value === "string" ? value : null;
		},
	};
}
