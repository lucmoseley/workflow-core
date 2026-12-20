// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newRepoSuite, readEndState, useWorlds } from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js --resume after a part-way stop", () => {
	const held = useWorlds(false);

	it("compares end states built on different dates as equal, and any other change to the doc map as a difference (#8293)", () => {
		const s = held.world.at("push");
		const docMap = path.join(s.clone, "docs/doc-map.md");
		const readDateLine = (text: string) => /^v1\.0 · .+$/m.exec(text)?.[0];
		expect(readDateLine(fs.readFileSync(docMap, "utf8"))).not.toBe(
			readDateLine(held.golden.docMap),
		);
		expect(readEndState(s).tree).toBe(held.goldenEnd.tree);
		fs.appendFileSync(docMap, "\nOne more line.\n");
		expect(readEndState(s).tree).not.toBe(held.goldenEnd.tree);
	});
});
