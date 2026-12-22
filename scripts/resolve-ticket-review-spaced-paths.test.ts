// @vitest-environment node
// #7986

import fs from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import {
	reviewRecordSandbox,
	TIER_LINE,
} from "./lib/resolve-ticket-review-testkit.ts";

const { sb, setUp, gitHere, onTicket, refused, passes } = reviewRecordSandbox();

describe("a review record in the close comment (#3846)", () => {
	const buildReplay = () => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "dir"));
		fs.writeFileSync(path.join(sb.repo, "untouched.ts"), "0\n");
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "0\n");
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.mkdirSync(path.join(sb.repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "1\n");
		fs.writeFileSync(path.join(sb.repo, "docs", "my file.md"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		return (paths: string) =>
			`**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}, paths ${paths}`;
	};

	it("refuses a path its replay leaves unchanged with a remedy that, followed, clears it (#4050)", () => {
		setUp();
		onTicket(TIER_LINE);
		const record = buildReplay();
		refused(
			record("dir/a.ts,untouched.ts"),
			'write the record with the marker\'s paths= less any of "untouched.ts" it names',
		);
		passes(record("dir/a.ts"));
	});

	it.each([
		"docs/my file.md",
		"dir/a.ts,docs/my file.md",
		"`dir/a.ts`, `docs/my file.md`",
	])("takes a path holding a space as one path: paths %s (#4050)", (paths) => {
		setUp();
		onTicket(TIER_LINE);
		passes(buildReplay()(paths));
	});

	it("judges a comma-separated entry holding a space whole though its words name changed paths (#4050)", () => {
		setUp();
		onTicket(TIER_LINE);
		refused(
			buildReplay()("dir/a.ts,docs/my file.md,dir a.ts"),
			'less any of "dir a.ts" it names',
		);
	});

	it("names an entry holding a space whole where no word of it changed (#4050)", () => {
		setUp();
		onTicket(TIER_LINE);
		refused(
			buildReplay()("dir/a.ts,docs/no file.md"),
			'whose paths hold "docs/no file.md", no path changed',
		);
	});
});
