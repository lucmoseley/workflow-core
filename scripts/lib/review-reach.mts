import { SHORT_SHA } from "./git.js";

export type Read<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly why: string };

export interface QueuedRef {
	readonly name: string;
	readonly sha: string;
}

export interface RefChange {
	readonly fork: string;
	readonly paths: readonly string[];
}

export interface ReachInput {
	readonly touched: readonly string[];
	readonly ownRef: string | null;
	readonly refs: readonly QueuedRef[];
	readonly mainRef: string;
	readonly changeOf: (ref: QueuedRef) => Read<RefChange>;
}

const short = (sha: string) => sha.slice(0, SHORT_SHA);

function refLines(
	ref: QueuedRef,
	change: Read<RefChange>,
	touched: readonly string[],
	mainRef: string,
): string[] {
	if (!change.ok)
		return [
			`  ${ref.name} at ${short(ref.sha)}: its change since ${mainRef} will not read (${change.why}); read it by hand`,
		];
	const shared = change.value.paths.filter((p) => touched.includes(p));
	if (shared.length === 0) return [];
	return [
		`  ${ref.name} at ${short(ref.sha)}: ${shared.join(", ")}`,
		`    git diff ${change.value.fork} ${ref.sha} -- ${shared.join(" ")}`,
	];
}

export function reachReport(input: ReachInput): string {
	const siblings = input.refs.filter((r) => r.name !== input.ownRef);
	const found = siblings.flatMap((ref) =>
		refLines(ref, input.changeOf(ref), input.touched, input.mainRef),
	);
	return found.length === 0
		? `No other queued ref touches a path this diff touches (${siblings.length} read).\n`
		: [
				"Other queued refs that touch a path this diff touches, each with the command that reads its change there:",
				...found,
				"",
			].join("\n");
}
