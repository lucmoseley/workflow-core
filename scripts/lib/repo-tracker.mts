import { caught } from "./caught.js";
import { gh } from "./gh.js";
import type { ORIGINS } from "./issue-origin.js";
import { ORIGIN_LABELS, originLabel } from "./issue-origin.js";
import { readConfig, resolveKey } from "./workflow-core-config.js";

export function readTracker(root: string): {
	tracker: string | null;
	fault: string | null;
} {
	try {
		const fault = readConfig({ root, quiet: true }).faults.find(
			(f) => f.kind !== "unknown-key",
		);
		if (fault) return { tracker: null, fault: fault.text };
		const tracker = resolveKey("tracker", { root });
		return typeof tracker === "string" && tracker
			? { tracker, fault: null }
			: { tracker: null, fault: "no tracker resolves" };
	} catch (e) {
		return { tracker: null, fault: caught(e).message };
	}
}

export function ensureOriginLabel(
	origin: (typeof ORIGINS)[number],
	repo: string,
) {
	const label = ORIGIN_LABELS.find((l) => l.name === originLabel(origin));
	if (!label) throw new Error(`${origin} is not in the origin label plan`);
	gh([
		"label",
		"create",
		label.name,
		"--repo",
		repo,
		"--color",
		label.color,
		"--description",
		label.description,
		"--force",
	]);
}

export function readOwner(root: string): string {
	const { tracker } = readTracker(root);
	return String(tracker ?? "").split("/")[0] ?? "";
}
