// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildCoreReader,
	buildSteps,
	publish,
	trial,
} from "./adopter-trial-testkit.ts";

describe("a trial of the release candidate on an adopter (#8625)", () => {
	it("runs the tests that reach the core, by name or through what they load, and no other", () => {
		publish({
			"named.test.js": buildCoreReader("new"),
			"kit.js": buildCoreReader("new"),
			"loads.test.js": 'require("./kit.js");',
			"mid.js": 'require("./kit.js");',
			"deep.test.js": 'require("./mid.js");',
			"apart.test.js": "process.exit(1);",
		});
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toMatch(/^adopter trial: shop, \d+ s\n/);
		expect(text).toContain("ran 3 core-touching test file(s) (`node run.js`)");
		expect(text).toContain("no helper_check ran: the adopter declares none");
	});

	it("refuses a test the current pin passes and the candidate fails, naming the repo, the file and the token that covers it", () => {
		publish({
			"a.test.js": buildCoreReader("old"),
			"b.test.js": buildCoreReader("new"),
		});
		const { refusals } = trial();
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatch(/^shop: a\.test\.js passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("`shop:a.test.js`");
		expect(refusals[0]).toContain("FAIL a.test.js");
	});

	it("lets a failure through where an [act] step carries its token, and reports it", () => {
		publish({ "a.test.js": buildCoreReader("old") });
		const { text, refusals } = trial(
			buildSteps("- [act] Expect the new answer in", "  `shop:a.test.js`."),
		);
		expect(refusals).toEqual([]);
		expect(text).toContain("a.test.js fails, and an [act] step covers it");
	});

	it("still refuses where a [notice] or another repo's [act] step names the file", () => {
		publish({ "a.test.js": buildCoreReader("old") });
		expect(
			trial(
				buildSteps(
					"- [notice] See `shop:a.test.js`.",
					"- [act] Mend `other:a.test.js`.",
				),
			).refusals,
		).toHaveLength(1);
	});

	it("lets a test already red on the current pin through, and reports it", () => {
		publish({ "a.test.js": buildCoreReader("neither") });
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain(
			"a.test.js is already red on v1.0.0, and its output names no single test",
		);
	});

	it("reruns a red once, and reports one that then passes", () => {
		publish({
			"a.test.js": `// WORKFLOW_CORE_DIR
const fs = require("node:fs");
if (fs.existsSync("ran")) process.exit(0);
fs.writeFileSync("ran", "");
process.exit(1);`,
		});
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain("a.test.js failed once, then passed");
	});
});
