export const SCRIPT = "scripts/check-context-budget.js";
export const FILES = [
	/^docs\/agents\/.*\.md$/,
	/^docs\/[^/]+\.md$/,
	/^CLAUDE\.md$/,
	/^\.claude\/.*\.md$/,
	/^\.claude\/output-styles\//,
];
export const PLANTS = {
	"many small faults": { seed: 77_120, count: 90 },
	"many small faults, again": { seed: 31_006, count: 90 },
};
export const ARGS = [[], ["--json"]];
