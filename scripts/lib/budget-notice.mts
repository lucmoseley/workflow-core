import { isActionable } from "./refill-block-core.js";
import { sessionIdsOf } from "./refill-breaker.js";
import { buildBudgetNotice } from "./refill-budget.js";
import { readState } from "./refill-state.js";
import { readThroughput } from "./throughput-reads.js";

export function readBudgetNotice(
	session: string | null,
	log: (line: string) => void,
): string | null {
	if (session === null) return null;
	const launch = readState(log).launches.find(
		(l) => isActionable(l) && sessionIdsOf(l).has(session),
	);
	if (launch === undefined) return null;
	return buildBudgetNotice(
		launch,
		readThroughput({
			roots: [launch.root],
			launches: [launch],
			lookbackOf: () => launch.launchedAt,
			now: Date.now(),
		}),
	);
}
