// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readRunningCode } from "./refill-code.js";
import {
	codeDir,
	dir,
	loopProc,
	moreTicks,
	push,
	readLogLines,
	readTicks,
	refillCodeFixture,
	short,
	startLoop,
	until,
} from "./refill-code-testkit.ts";

refillCodeFixture();

describe("adoption", () => {
	it("adopts a tip changing its lib at the next tick, under the same pid, holding its lock", async () => {
		const first = await startLoop();
		const pid = loopProc?.pid;
		const kept = ["control.json", "state.json", "gates.json"];
		for (const f of kept)
			fs.writeFileSync(
				path.join(dir, f),
				`{"stopRequested":true,"runFrom":1,"of":"${f}"}\n`,
			);
		const before = kept.map((f) => fs.readFileSync(path.join(dir, f)));
		const tip = push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
		const lines = readLogLines();
		expect(lines.filter((l) => l.startsWith("adopting "))).toEqual([
			`adopting ${short(path.basename(path.dirname(path.dirname(first))))}..${short(tip)}`,
		]);
		expect(lines).not.toContain("lock refused");
		expect(readTicks().at(-1)).toContain(`pid ${pid}`);
		expect(kept.map((f) => fs.readFileSync(path.join(dir, f)))).toEqual(before);
		expect(readRunningCode(Number(pid), codeDir)).toEqual({
			code: short(tip),
		});
		await moreTicks(2);
		expect(fs.readdirSync(codeDir).sort()).toEqual(
			[path.basename(path.dirname(path.dirname(first))), tip].sort(),
		);
	});

	it("adopts a tip changing an .mts it reaches only through another .mts's import (#6278)", async () => {
		await startLoop();
		const tip = push({ "esm/leaf.mts": "export const leaf = 2;\n" });
		await until(
			() => readLogLines().some((l) => l.startsWith("adopting ")),
			"the adopt",
		);
		expect(readLogLines().filter((l) => l.startsWith("adopting "))).toEqual([
			expect.stringMatching(new RegExp(`\\.\\.${short(tip)}$`)),
		]);
	});

	it("leaves the process alone on a tip changing only docs and tests", async () => {
		await startLoop();
		push({ "docs/notes.md": "more\n", "scripts/lib/marker.test.ts": "//\n" });
		await moreTicks(4);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
	});

	it("refuses a tip whose program throws on load, once, ticking on the old code", async () => {
		await startLoop();
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		await until(
			() => readLogLines().some((l) => l.startsWith("not adopting")),
			"the refusal",
		);
		await moreTicks(4);
		const refusals = readLogLines().filter((l) => l.startsWith("not adopting"));
		expect(refusals).toHaveLength(1);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
		expect(refusals[0]).toMatch(
			new RegExp(
				`^not adopting ${short(bad)}: its program does not load: exit 1, Error: boom; running `,
			),
		);
		expect(readTicks().at(-1)).toContain(" one ");
		expect(fs.existsSync(path.join(codeDir, bad))).toBe(false);
	});
});
