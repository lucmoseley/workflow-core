import {
	GATE_PEAK_RUNS,
	gateRepoName,
	gateRunLogPath,
	longestRecentGateRunS,
	readGateRunsAt,
	SHORT_GATE_MAX_S,
} from "./gate-seat.js";

export type FigureReading =
	| { state: "unknown" }
	| { state: "unread"; why: string }
	| { state: "thin" }
	| { state: "read"; value: number; means: string };

const FIGURES: Record<string, (root: string) => FigureReading> = {
	"gate-run-recent-max-s": (root) => {
		const file = gateRunLogPath(root);
		const runs = readGateRunsAt(file);
		if (runs === null)
			return {
				state: "unread",
				why: `${file ?? "the gate-run log"} cannot be read`,
			};
		const value = longestRecentGateRunS(runs, gateRepoName(root));
		return value === null
			? { state: "thin" }
			: {
					state: "read",
					value,
					means: `the longest of the live gate command's last ${GATE_PEAK_RUNS} passed or red gate runs, in seconds; over ${SHORT_GATE_MAX_S}, the short-gate pass (workflow-core#5450) is lost`,
				};
	},
};

export const REVISIT_FIGURE_NAMES = Object.keys(FIGURES);

export function readFigure(name: string, root: string): FigureReading {
	const read = Object.hasOwn(FIGURES, name) ? FIGURES[name] : undefined;
	return read ? read(root) : { state: "unknown" };
}
