export const SCRIPT = "scripts/check-instruction-surface.js";
export const FILES = [
	/^docs\/agents\/.*\.md$/,
	/^docs\/[^/]+\.md$/,
	/^CLAUDE\.md$/,
	/^\.claude\/.*\.md$/,
	/^\.claude\/output-styles\//,
	/^\.claude\/settings\.json$/,
	/^scripts\/[^/]+\.(js|sh|mts)$/,
	/^scripts\/lib\/[^/]+\.(js|mts|sh)$/,
];
export const PLANTS = {
	"many small faults": { seed: 64_411, count: 90 },
	"many small faults, again": { seed: 20_953, count: 90 },
};
export const ARGS = [["--json"], [], ["--threshold", "1"]];
