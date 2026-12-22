// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ALL,
	gateId,
	hook,
	SCRIPT,
	temps,
} from "./lib/precommit-dispatch-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";

describe("the hook's dispatcher line", () => {
	it("exits 1 on a member's FAIL, its report on stderr, still loading every row after and spooling each row's ms, exit and policy (#8054)", () => {
		const at = ALL.findIndex((id) =>
			GATES.some(
				(g) => g.script === `scripts/${id}.js` && g.args[0] === "--against",
			),
		);
		const red = ALL[at] ?? "";
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-spool-"));
		temps.push(dir);
		const spool = path.join(dir, "spool");

		const r = hook(
			{ ...SCRIPT, red: "x\n" },
			{ act: `${red}:fail`, env: { WFC_HOOK_SPOOL: spool } },
		);

		expect(at).toBeGreaterThan(0);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${red} fault`);
		expect(r.loaded).toEqual(ALL);
		const lines = fs
			.readFileSync(spool, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => l.split("\t"));
		expect(lines[0]?.[0]).toBe("c");
		expect(JSON.parse(lines[0]?.[1] ?? "")).toHaveProperty("dir");
		expect(lines[1]).toEqual(["f", "2"]);
		const rows = lines.filter((l) => l[0] === "r");
		const gateOf = (id: string) => GATES.find((g) => gateId(g.script) === id);
		expect(rows.map((l) => [l[1], l[3], l[4]])).toEqual(
			ALL.map((id) => [
				gateOf(id)?.id,
				id === red ? "1" : "0",
				gateOf(id)?.policy,
			]),
		);
		expect(rows.every((l) => /^\d+$/.test(l[2] ?? ""))).toBe(true);
	});

	it("exits with a program row's own code, its report on stderr", () => {
		const id =
			ALL.find((n) =>
				GATES.some(
					(g) => g.kind === "program" && g.script === `scripts/${n}.js`,
				),
			) ?? "";
		const r = hook({ ...SCRIPT, red: "x\n" }, { act: `${id}:fail` });
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${id} fault`);
		expect(r.loaded).toEqual(ALL);
	});
});
