// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	cfg,
	dir,
	implementRan,
	ME,
	PARAGRAPH,
	record,
	repo,
	run,
	timesIn,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { seenFrom } from "./lib/core-path-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { docPath } from "./lib/script-path.js";

backstopFixture();

const fromRepo = <T>(read: () => T) => seenFrom(repo, read);
const closingSteps = () =>
	fromRepo(() => readRuleText("implement-closing-steps"));
const dispatchShape = () =>
	fromRepo(() => readRuleText("review-dispatch-shape"));
const readerDispatch = () =>
	fromRepo(() => readRuleText("concision-reader-dispatch"));

describe("the /implement closing steps — #2031", () => {
	it("prints them whole on the prose nag of an /implement session", () => {
		implementRan();
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain("has not run a concision pass");
		expect(reason).toContain(closingSteps());
		expect(timesIn(reason, readerDispatch()), "the reader clause (#7416)").toBe(
			1,
		);
	});

	it("prints them whole on the code nag of an /implement session", () => {
		implementRan();
		write("scripts/tiny.ts", "export const x = 1;\n");
		record("scripts/tiny.ts", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain(closingSteps());
		expect(timesIn(reason, readerDispatch()), "the reader clause (#7416)").toBe(
			1,
		);
	});

	it("leaves them off the nag of a session that never ran /implement", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain("has not run a concision pass");
		expect(reason).not.toContain(closingSteps());
	});

	it("prints nothing when an /implement session owes no pass", () => {
		implementRan();
		write("docs/mine.md", "three short words\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});
});

describe("a rule store that cannot supply the fragments (#3439)", () => {
	const noRules = () => {
		const empty = path.join(dir, "no-rules");
		fs.mkdirSync(empty);
		return { WFC_RULES_DIR: empty, WFC_RULES_FALLBACK_DIR: empty };
	};

	it("names the closing steps' path and logs the miss", () => {
		implementRan();
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop", ME, noRules()) ?? "";
		expect(reason).not.toContain(closingSteps());
		expect(reason).toContain(
			`its closing steps are in ${fromRepo(() => docPath("agents/rules/implement-closing-steps.txt"))}.`,
		);
		expect(readGuardErrorsLog(cfg)).toContain(
			"rule:implement-closing-steps unreadable",
		);
	});

	it("names the reader clause's path on the prose nag and logs the miss", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop", ME, noRules()) ?? "";
		expect(reason).toContain(
			`dispatching its fresh readers as ${fromRepo(() => docPath("agents/rules/concision-reader-dispatch.txt"))} says. Then report`,
		);
		expect(readGuardErrorsLog(cfg)).toContain(
			"rule:concision-reader-dispatch unreadable",
		);
	});

	it("names the dispatch shape's path and logs the miss", () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		const reason = run("stop", ME, noRules()) ?? "";
		expect(reason).not.toContain(dispatchShape());
		expect(reason).toContain(
			`Dispatch the review runs as ${fromRepo(() => docPath("agents/rules/review-dispatch-shape.txt"))} says.`,
		);
		expect(readGuardErrorsLog(cfg)).toContain(
			"rule:review-dispatch-shape unreadable",
		);
	});
});
