// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	callsPath,
	type Fixture,
	type Kid,
	readCalls,
	readState,
	run,
	setUpArchiveDir,
	spawn,
	stubGh,
} from "./lib/archive-closed-children-testkit.ts";

setUpArchiveDir();

describe("reusing an existing container", () => {
	it("moves only the newly closed direct children, creating nothing", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "closed",
					parent: 8,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(false);

		const s = readState();
		const child = s.kids.find((k: Kid) => k.number === 11);
		expect(child.parent).toBe(50);
	});

	it("running it twice creates no second empty container", () => {
		const fx: Fixture = {
			map: 8,
			kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
		};
		const stub = stubGh(fx);
		const first = spawn(stub, [String(fx.map)]);
		expect(first.status).toBe(0);

		fs.writeFileSync(callsPath(), "");
		const second = spawn(stub, [String(fx.map)]);
		expect(second.status).toBe(0);
		expect(second.out).toContain("nothing to archive");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);

		const s = readState();
		const containers = s.kids.filter((k: Kid) => k.number >= 9000);
		expect(containers.length).toBe(1);
	});

	it("finds an orphaned container by search and links + closes it (#92)", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "open",
					parent: null,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("reusing it");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number === 50);
		expect(container.parent).toBe(8);
		expect(container.state).toBe("closed");
	});

	it("is BROKEN, creating nothing, when the container search answers a row with no state (#6093), against finds an orphaned container by search and links + closes it (#92)", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					parent: null,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			'the issues titled "Archive: closed children of #8": row 0: field state is not a string',
		);
		expect(r.out).toContain("No child was archived");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});

	it("closes a container found already linked but not yet closed", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "open",
					parent: 8,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(true);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number === 50);
		expect(container.state).toBe("closed");
	});
});
