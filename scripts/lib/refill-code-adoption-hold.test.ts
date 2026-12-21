// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REAL_PROC } from "./proc-root.mts";
import { FIELD, parentInFields, readStatFields } from "./proc-stat.js";
import {
	CHILD,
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
	const readZombiesOf = (pid: number) =>
		fs.readdirSync(REAL_PROC).filter((entry) => {
			const fields = /^\d+$/.test(entry)
				? readStatFields(entry, REAL_PROC)
				: null;
			return parentInFields(fields) === pid && fields?.[FIELD.state] === "Z";
		});

	const readSpawned = () =>
		readLogLines().filter((l) => l.startsWith("spawned "));

	async function adoptPastChild(marker: string) {
		const seen = readSpawned().length;
		fs.writeFileSync(path.join(dir, "child"), "");
		await until(() => readSpawned().length > seen, "the child");
		const tip = push({
			"scripts/lib/marker.js": `module.exports = "${marker}";\n`,
		});
		await until(
			() => readLogLines().some((l) => l.startsWith(`holding ${short(tip)}`)),
			"the hold",
		);
		expect(readTicks().at(-1)).not.toContain(` ${marker} `);
		fs.rmSync(path.join(dir, "child"));
		await until(
			() => readTicks().some((l) => l.includes(` ${marker} `)),
			"the new code",
		);
	}

	it("holds an adopt while a child of the image runs, so no exec leaves a zombie, across two adopts (#5668)", async () => {
		await startLoop();
		const pid = Number(loopProc?.pid);
		await adoptPastChild("two");
		await adoptPastChild("three");
		await moreTicks(2);
		expect(readZombiesOf(pid), readLogLines().join("\n")).toEqual([]);
		expect(readTicks().at(-1)).toContain(`pid ${pid}`);
		expect(readLogLines().filter((l) => l.startsWith("holding "))).toHaveLength(
			2,
		);
	});

	it("adopts past a zombie an earlier image left, which no image can reap (#5668)", async () => {
		const flag = path.join(dir, "inherited");
		fs.writeFileSync(flag, "");
		const leadIn = [
			"-e",
			`const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", ${JSON.stringify(CHILD)}, ${JSON.stringify(flag)}], { stdio: "ignore" });
process.execve(process.execPath, [process.execPath, ...process.argv.slice(1)], process.env);`,
		];
		await startLoop({}, { leadIn });
		fs.rmSync(flag);
		const pid = Number(loopProc?.pid);
		await until(() => readZombiesOf(pid).length === 1, "the inherited zombie");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
		expect(readLogLines().some((l) => l.startsWith("holding "))).toBe(false);
	});

	it("adopts nothing while held, as by a running gate sweep or a pending stop, then adopts once released", async () => {
		await startLoop();
		fs.writeFileSync(path.join(dir, "hold"), "");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await moreTicks(4);
		expect(readLogLines().some((l) => l.startsWith("adopting "))).toBe(false);
		fs.rmSync(path.join(dir, "hold"));
		await until(
			() => readTicks().some((l) => l.includes(" two ")),
			"the new code",
		);
	});
});
