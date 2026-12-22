import {
	ACTING_ROW,
	buildImplicitRows,
	perCaseRoots,
	type Result,
	region,
} from "./guard-registry-testkit.ts";

export const { build } = perCaseRoots("guard-registry-implicit-");

export const script = "#!/bin/sh\n# Does a thing.\nexit 0\n";

export const rowFor = (rel: string, row: Record<string, string> = ACTING_ROW) =>
	buildImplicitRows({ [rel]: row });

export const rules = region(
	"- A rule. **Unenforceable**: nothing can check it.",
);

export function implicitOf(r: Result) {
	return (
		r.json as unknown as {
			implicit: {
				file: string;
				triggers: string[];
				annotation: Record<string, string> | null;
			}[];
		}
	).implicit;
}
