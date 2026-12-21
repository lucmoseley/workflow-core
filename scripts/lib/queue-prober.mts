import path from "node:path";
import { SelectionFailed } from "./changed-selection.js";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { asObject, isStrings } from "./json-shape.mts";
import type { LaunchRoute } from "./launch-route.js";
import { noteRender, validRenders } from "./run-prep.mts";

export interface QueuePlan {
	source: string | null;
	argv: string[];
	allCached: boolean;
	weight: { resolvedFiles: number | null; wholeSlot: boolean };
}

export interface Prober<O> {
	probe: (route: LaunchRoute, options: O) => QueuePlan | null;
	emptied: (route: LaunchRoute, options: O) => string | null;
}

interface RequestOptions {
	launch: { argv?: string[] | null };
	root?: string;
	err?: { write: (s: string) => unknown };
}

const QUEUE_PROBE = path.join(import.meta.dirname, "..", "queue-probe.mts");

export const unprobedLine = (error: unknown) =>
	`--queue: the selection could not be probed (${error}) — the run waits for its slot (workflow-core#1016).\n`;

function parseQueuePlan(value: unknown): QueuePlan | null {
	const plan = asObject(value);
	const weight = asObject(plan?.weight);
	if (!plan || !weight) return null;
	const { source, argv, allCached } = plan;
	const { resolvedFiles, wholeSlot } = weight;
	if (source !== null && typeof source !== "string") return null;
	if (!isStrings(argv) || typeof allCached !== "boolean") return null;
	if (resolvedFiles !== null && !Number.isInteger(resolvedFiles)) return null;
	if (typeof wholeSlot !== "boolean") return null;
	return {
		source,
		argv,
		allCached,
		weight: { resolvedFiles: resolvedFiles as number | null, wholeSlot },
	};
}

const parseReply = (text: string): Record<string, unknown> | null => {
	try {
		const reply: unknown = JSON.parse(text);
		return asObject(reply);
	} catch {
		return null;
	}
};

// workflow-core#7328
export function childProber<O extends RequestOptions>(
	script = QUEUE_PROBE,
): Prober<O> {
	const ask = (
		mode: "probe" | "emptied",
		route: LaunchRoute,
		options: O,
	): unknown => {
		const result = spawnRaw(process.execPath, [script], {
			input: JSON.stringify({
				mode,
				argv: options.launch.argv ?? [],
				sessionId: route.sessionId,
				launch: options.launch,
				root: options.root ?? null,
			}),
			stdio: ["pipe", "inherit", "inherit", "pipe"],
			timeout: NO_TIMEOUT,
		});
		if (result.error) throw result.error;
		const reply = parseReply(String(result.output?.[3] ?? ""));
		if (!reply)
			throw new Error(
				`the probe child exited ${String(result.status ?? result.signal)} without an answer`,
			);
		for (const spend of validRenders(reply.renders))
			noteRender(spend, { inWait: mode === "emptied" });
		if (typeof reply.selectionFailed === "string")
			throw new SelectionFailed(reply.selectionFailed);
		if (typeof reply.error === "string") throw new Error(reply.error);
		return reply.value;
	};
	return {
		probe: (route, options) => {
			try {
				const plan = parseQueuePlan(ask("probe", route, options));
				if (plan) return plan;
				throw new Error("the probe child answered no queue plan");
			} catch (error) {
				if (error instanceof SelectionFailed) throw error;
				(options.err ?? process.stderr).write(unprobedLine(error));
				return null;
			}
		},
		emptied: (route, options) => {
			const value = ask("emptied", route, options);
			return typeof value === "string" ? value : null;
		},
	};
}
