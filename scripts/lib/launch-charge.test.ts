// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chargeMb } from "./launch-charge.js";

const named = (n: number) =>
	Array.from({ length: n }, (_, i) => `scripts/a${i}.test.ts`);

describe("lib/launch-charge.js", () => {
	it.each([
		["a whole suite (#7516)", { kind: "suite" }, 2950],
		[
			"a part-suite on its line (#7516)",
			{ kind: "part", files: 10, workers: 3 },
			860 + 300 * 3 + 20 * 10,
		],
		[
			"a part-suite never above the whole suite",
			{ kind: "part", files: 400, workers: 5 },
			2950,
		],
		["pytest at no workers (#4112)", { kind: "pytest", workers: 0 }, 150],
		["pytest at 8 workers", { kind: "pytest", workers: 8 }, 150 + 75 * 8],
		["`node --test`", { kind: "node-test" }, 381],
		["`next build`", { kind: "next-build" }, 979],
		["pre-commit's dispatcher", { kind: "precommit-dispatch" }, 500],
		[
			"a landing's dispatcher (#8309)",
			{ kind: "precommit-dispatch", landing: true },
			850,
		],
		["a TypeScript 5 type-check (#4849)", { kind: "tsc", major: 5 }, 2045],
		["a TypeScript 7 type-check (#6377)", { kind: "tsc", major: 7 }, 2050],
		[
			"a warm TypeScript 7 type-check, its cap (#6377)",
			{ kind: "tsc", major: 7, warm: true },
			1750,
		],
		[
			"a warm type-check on a major with no warm figure, cold",
			{ kind: "tsc", major: 5, warm: true },
			2045,
		],
		[
			"a warm type-check on an unread compiler, the highest cold",
			{ kind: "tsc", warm: true },
			2050,
		],
		["a type-check on an unread compiler, the highest", { kind: "tsc" }, 2050],
		[
			"a type-check on a major unmeasured, the highest",
			{ kind: "tsc", major: 6 },
			2050,
		],
		[
			"a lander's whole run, a shard's (#4771)",
			{ kind: "lander", files: [] },
			2950,
		],
		[
			"a lander's named run of one file",
			{ kind: "lander", files: named(1) },
			940,
		],
		[
			"a lander's named run of six files",
			{ kind: "lander", files: named(6) },
			940,
		],
		[
			"a lander's named run past six files, whole (#3973)",
			{ kind: "lander", files: named(7) },
			2950,
		],
		[
			"a lander's whole run at its repo's measured peak (#5705)",
			{ kind: "lander", files: [], wholeMb: 650 },
			650,
		],
		[
			"a lander's named run its own figure past a measured peak (#5705)",
			{ kind: "lander", files: named(1), wholeMb: 650 },
			940,
		],
	] as const)("charges %s", (_, launch, mb) => {
		expect(chargeMb(launch)).toBe(mb);
	});
});
