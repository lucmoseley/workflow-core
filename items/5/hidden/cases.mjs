export const SCRIPT = "scripts/check-guard-registry.js";
export const FILES = [
	/^docs\/.*\.md$/,
	/^CLAUDE\.md$/,
	/^\.claude\/.*\.md$/,
	/^scripts\/[^/]+\.(js|sh|mts)$/,
	/^scripts\/lib\/[^/]+\.(js|mts|sh)$/,
];
export const PLANTS = {
	"many small faults": { seed: 51_483, count: 260 },
	"many small faults, again": { seed: 90_217, count: 260 },
};
// Not findings: how ignored paths were found, and which command clears a stale row.
export const SKIP = [
	/^Gitignore filter: /,
	/^ {2}(?:node scripts\/check-guard-registry\.js |.*with )--review/,
];
