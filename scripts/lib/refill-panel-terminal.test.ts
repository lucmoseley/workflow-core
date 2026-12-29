// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPanel } from "./refill-panel-terminal.js";

const ESC = String.fromCharCode(27);
const RESTORE = `${ESC}[?1004l${ESC}[?1003l${ESC}[?2004l${ESC}[?1006l${ESC}[?1000l${ESC}[?25h${ESC}[?1049l`;
const STATUS = JSON.stringify({
	running: true,
	stopRequested: false,
	codeSha: "abc1234",
	paused: null,
	lastTick: null,
	concurrency: { live: 1, working: 1, waiting: [], room: null },
	repos: [],
	seats: { readings: [] },
	overflow: [],
	burnMode: { on: false, disagreeing: [], error: null },
});
const noop = (): void => undefined;
const drawnRowOf = (t: { text: () => string }, text: string) => {
	const frame = t.text().slice(t.text().lastIndexOf(`${ESC}[?25l`));
	const before = frame.slice(0, frame.indexOf(text));
	return Number(
		before
			.match(/\[(\d+);3H/g)
			?.at(-1)
			?.match(/\d+/)?.[0],
	);
};
const ESCAPE_WAIT_MS = 50;
const POLL_MS = 3000;
const PIN = "/pins/def/scripts/refill-panel.js";

function terminal(over: Partial<Parameters<typeof openPanel>[0]> = {}) {
	const written: string[] = [];
	const raw: boolean[] = [];
	const stdin = Object.assign(new EventEmitter(), {
		setRawMode: (on: boolean) => raw.push(on),
		setEncoding: noop,
		resume: noop,
	});
	const stdout = Object.assign(new EventEmitter(), {
		columns: 80,
		rows: 24,
		write: (s: string) => written.push(s),
	});
	const exits: number[] = [];
	const proc = Object.assign(new EventEmitter(), {
		exit: (code: number) => {
			exits.push(code);
			proc.emit("exit");
		},
	});
	const crashes: unknown[] = [];
	let alive = true;
	let moved: string | null = null;
	let busy = false;
	let execFails = false;
	const execs: { program: string; restored: boolean }[] = [];
	const logged: string[] = [];
	const calls: string[][] = [];
	let focusReturns = 0;
	openPanel({
		pid: 4242,
		stdin,
		stdout,
		proc,
		run: async (argv: string[]) => {
			calls.push(argv);
			return { code: 0, stdout: STATUS, stderr: "" };
		},
		runBurn: async () => ({ code: 0, stdout: "", stderr: "" }),
		resolveTopic: async () => ({ why: "no topic here" }),
		returnFocus: async () => {
			focusReturns += 1;
			return { code: 0, stdout: "", stderr: "" };
		},
		isAlive: () => alive,
		now: () => 0,
		readMoved: () => moved,
		isBusy: () => busy,
		exec: (program: string) => {
			execs.push({ program, restored: written.join("").endsWith(RESTORE) });
			if (execFails) throw new Error("ENOENT");
		},
		log: (line: string) => logged.push(line),
		reportCrash: (err: unknown) => crashes.push(err),
		...over,
	});
	return {
		calls,
		crashes,
		focusReturns: () => focusReturns,
		execs,
		logged,
		exits,
		proc,
		raw,
		stdin,
		text: () => written.join(""),
		goGone: () => {
			alive = false;
		},
		movePin: (to: string) => {
			moved = to;
		},
		setBusy: (on: boolean) => {
			busy = on;
		},
		failExec: () => {
			execFails = true;
		},
	};
}

describe("the panel's terminal", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("opens raw, on the alternate screen, with SGR mouse reports", () => {
		const t = terminal();
		expect(t.raw).toEqual([true]);
		expect(t.text()).toContain(`${ESC}[?1049h`);
		expect(t.text()).toContain(`${ESC}[?1000h${ESC}[?1006h`);
		expect(t.text()).toContain(`${ESC}[?2004h`);
	});

	it("asks for focus reports on opening, whatever it can draw", () => {
		expect(terminal().text()).toContain(`${ESC}[?1004h`);
	});

	it("shows the pointer while the pane has focus, and only then", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(0);
		expect(t.text()).not.toContain("❯");
		t.stdin.emit("data", `${ESC}[I`);
		expect(t.text()).toContain("❯");
		const before = t.text().length;
		t.stdin.emit("data", `${ESC}[O`);
		expect(t.text().slice(before)).not.toContain("❯");
	});

	it("runs no focus command on opening (#4065)", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(3 * POLL_MS);
		expect(t.focusReturns()).toBe(0);
	});

	it("hands focus back on a click, and on Esc once its wait ends", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(0);
		t.stdin.emit("data", `${ESC}[<0;9;2M${ESC}[<0;9;2m`);
		expect(t.focusReturns()).toBe(1);
		await vi.advanceTimersByTimeAsync(0);
		t.stdin.emit("data", ESC);
		expect(t.focusReturns()).toBe(1);
		await vi.advanceTimersByTimeAsync(ESCAPE_WAIT_MS);
		expect(t.focusReturns()).toBe(2);
	});

	it("hands focus back on a click that slips off its cell", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(0);
		t.stdin.emit("data", `${ESC}[<0;9;2M${ESC}[<0;20;2m`);
		expect(t.focusReturns()).toBe(1);
		expect(t.calls.filter((argv) => argv[0] !== "status")).toEqual([]);
	});

	it.each([
		["SIGTERM", 143],
		["SIGHUP", 129],
		["SIGINT", 130],
	])("restores the terminal on %s", (signal, code) => {
		const t = terminal();
		t.proc.emit(signal);
		expect(t.text()).toContain(RESTORE);
		expect(t.raw).toEqual([true, false]);
		expect(t.exits).toEqual([code]);
	});

	it("restores the terminal on a crash, before saying what crashed", () => {
		const t = terminal();
		t.proc.emit("uncaughtException", new Error("boom"));
		expect(t.text()).toContain(RESTORE);
		expect(t.crashes).toHaveLength(1);
		expect(t.exits).toEqual([1]);
	});

	it("restores once however many ways out fire", () => {
		const t = terminal();
		t.proc.emit("SIGTERM");
		t.proc.emit("exit");
		expect(t.text().split(RESTORE)).toHaveLength(2);
	});

	it("still exits where restoring itself throws", () => {
		let gone = false;
		const stdout = Object.assign(new EventEmitter(), {
			columns: 80,
			rows: 24,
			write: () => {
				if (gone) throw new Error("EIO");
			},
		});
		const t = terminal({ stdout });
		gone = true;
		t.proc.emit("SIGHUP");
		expect(t.exits).toEqual([129]);
	});

	it("exits when the watched pid goes, and not before", () => {
		const t = terminal();
		vi.advanceTimersByTime(5000);
		expect(t.exits).toEqual([]);
		t.goGone();
		vi.advanceTimersByTime(1000);
		expect(t.exits).toEqual([0]);
		expect(t.text()).toContain(RESTORE);
	});

	it("restores the terminal, then runs the new pin's panel, once the pin moves (#7110)", () => {
		const t = terminal();
		vi.advanceTimersByTime(5000);
		expect(t.execs).toEqual([]);
		t.movePin(PIN);
		vi.advanceTimersByTime(1000);
		expect(t.execs).toEqual([{ program: PIN, restored: true }]);
		expect(t.raw).toEqual([true, false]);
	});

	it("starts no status read while a moved pin waits on a child, then moves once it ends (#7110)", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(0);
		const reads = t.calls.length;
		t.setBusy(true);
		t.movePin(PIN);
		await vi.advanceTimersByTimeAsync(3 * POLL_MS);
		expect(t.calls.length).toBe(reads);
		expect(t.execs).toEqual([]);
		t.setBusy(false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(t.execs.map((e) => e.program)).toEqual([PIN]);
	});

	it("stays open on its own code, logging why, where the pin's panel will not run (#7110)", async () => {
		const t = terminal();
		t.failExec();
		t.movePin(PIN);
		await vi.advanceTimersByTimeAsync(3000);
		expect(t.execs.map((e) => e.program)).toEqual([PIN]);
		expect(t.exits).toEqual([]);
		expect(t.raw).toEqual([true, false, true]);
		expect(t.text().endsWith(RESTORE)).toBe(false);
		expect(t.logged).toEqual([
			`refill-panel: staying on this panel's code, ${PIN} would not run: ENOENT`,
		]);
		await vi.advanceTimersByTimeAsync(POLL_MS);
		expect(t.calls.length).toBeGreaterThan(1);
	});

	it("exits on Ctrl+C", () => {
		const t = terminal();
		t.stdin.emit("data", String.fromCharCode(3));
		expect(t.exits).toEqual([0]);
	});

	it("hands a click on the Burn mode switch to the script's runner, not the loop's", async () => {
		const flips: string[][] = [];
		const t = terminal({
			runBurn: async (argv: string[]) => {
				flips.push(argv);
				return { code: 0, stdout: "", stderr: "" };
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		const cell = `5;${drawnRowOf(t, "Burn mode")}`;
		t.stdin.emit("data", `${ESC}[<0;${cell}M${ESC}[<0;${cell}m`);
		await vi.advanceTimersByTimeAsync(0);
		expect(flips).toEqual([["on"]]);
		expect(t.calls.flat()).not.toContain("on");
	});

	describe("the goal field", () => {
		const clickRow = (t: ReturnType<typeof terminal>, row: number) =>
			t.stdin.emit("data", `${ESC}[<0;5;${row}M${ESC}[<0;5;${row}m`);
		const statusWithGoal = JSON.stringify({
			...JSON.parse(STATUS),
			goal: { text: "#7", set: null },
		});
		const open = async () => {
			const presses: string[][] = [];
			const t = terminal({
				run: async (argv: string[]) => {
					if (argv[0] !== "status") presses.push(argv);
					return { code: 0, stdout: statusWithGoal, stderr: "" };
				},
			});
			await vi.advanceTimersByTimeAsync(0);
			const fieldRow = drawnRowOf(t, "Click to change it") - 1;
			clickRow(t, fieldRow);
			return { t, presses };
		};

		it("saves what was typed on Enter", async () => {
			const { t, presses } = await open();
			t.stdin.emit("data", "1\r");
			await vi.advanceTimersByTimeAsync(0);
			expect(presses).toEqual([["set", "--goal=#71", "--json"]]);
		});

		it("takes a lone escape as Esc once the wait is over, and not before", async () => {
			const { t, presses } = await open();
			t.stdin.emit("data", "1");
			t.stdin.emit("data", ESC);
			await vi.advanceTimersByTimeAsync(10);
			t.stdin.emit("data", "2");
			await vi.advanceTimersByTimeAsync(100);
			t.stdin.emit("data", ESC);
			await vi.advanceTimersByTimeAsync(100);
			t.stdin.emit("data", "\r");
			await vi.advanceTimersByTimeAsync(0);
			expect(presses).toEqual([]);
		});

		it("does not take an escape that starts a sequence as Esc", async () => {
			const { t, presses } = await open();
			t.stdin.emit("data", ESC);
			t.stdin.emit("data", "[D");
			await vi.advanceTimersByTimeAsync(100);
			t.stdin.emit("data", "1\r");
			await vi.advanceTimersByTimeAsync(0);
			expect(presses).toEqual([["set", "--goal=#17", "--json"]]);
		});
	});

	it("polls the status and runs nothing else with no click", async () => {
		const t = terminal();
		await vi.advanceTimersByTimeAsync(3 * POLL_MS);
		expect(t.calls.length).toBeGreaterThan(1);
		expect(new Set(t.calls.map((c) => c.join(" ")))).toEqual(
			new Set(["status --json"]),
		);
	});
});

describe("the wheel", () => {
	const Repos = [..."abcdefghijkl"].map((name) => ({
		name,
		root: `/${name}`,
		ticked: false,
		disabled: null,
	}));
	const WheelDown = `${ESC}[<65;5;5M`;
	const clickAt = (row: number, column = 5) =>
		`${ESC}[<0;${column};${row}M${ESC}[<0;${column};${row}m`;
	const RightBox = 14;
	let presses: string[][] = [];
	const shortTerminal = async (
		over: Partial<Parameters<typeof openPanel>[0]> = {},
	) => {
		const t = terminal({
			...over,
			run: async (argv: string[]) => {
				presses.push(argv);
				return {
					code: 0,
					stdout: JSON.stringify({ ...JSON.parse(STATUS), repos: Repos }),
					stderr: "",
				};
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		return t;
	};
	const ticks = () => presses.filter((argv) => argv[0] === "set");

	beforeEach(() => {
		presses = [];
		vi.useFakeTimers();
	});
	afterEach(() => vi.useRealTimers());

	it("redraws lower down the rows, and a click then presses the row showing", async () => {
		const t = await shortTerminal();
		expect(t.text()).not.toContain("[ ] l");
		t.stdin.emit("data", WheelDown.repeat(20));
		t.stdin.emit("data", clickAt(drawnRowOf(t, "[ ] l"), RightBox));
		await vi.advanceTimersByTimeAsync(0);
		expect(ticks()).toEqual([["set", "--tick", "l", "--json"]]);
	});

	it("presses the row showing when a click shares a read with a wheel report", async () => {
		const flips: string[][] = [];
		const t = await shortTerminal({
			runBurn: async (argv: string[]) => {
				flips.push(argv);
				return { code: 0, stdout: "", stderr: "" };
			},
		});
		t.stdin.emit("data", WheelDown + clickAt(drawnRowOf(t, "Burn mode")));
		await vi.advanceTimersByTimeAsync(0);
		expect(flips).toEqual([["on"]]);
	});

	it("leaves focus where it is on a wheel report", async () => {
		const t = await shortTerminal();
		t.stdin.emit("data", WheelDown);
		await vi.advanceTimersByTimeAsync(0);
		expect(t.focusReturns()).toBe(0);
	});
});

describe("the images' fallback", () => {
	const Dcs = `${ESC}P`;
	const Sixel = `${ESC}[?61;4;6;7c`;
	const Cell = `${ESC}[6;20;10t`;
	const HoverOn = `${ESC}[?1003h`;
	const SwitchRow = 2;
	const settled = async (t: ReturnType<typeof terminal>) => {
		await vi.advanceTimersByTimeAsync(0);
		return t;
	};
	const frameAfter = (t: ReturnType<typeof terminal>, ...answers: string[]) => {
		for (const answer of answers) t.stdin.emit("data", answer);
		return t.text();
	};

	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("asks for device attributes and the cell size on opening", () => {
		expect(terminal().text()).toContain(`${ESC}[c${ESC}[16t`);
	});

	it.each([
		["no answer", []],
		["Sixel not reported", [`${ESC}[?61;6;7c`, Cell]],
		["Sixel with another cell size", [Sixel, `${ESC}[6;16;8t`]],
		["Sixel with no cell answer", [Sixel]],
		["the cell with no attributes answer", [Cell]],
	])(
		"keeps the text controls and asks for no motion on %s",
		async (_, answers) => {
			const t = await settled(terminal());
			const text = frameAfter(t, ...answers);
			expect(text).not.toContain(Dcs);
			expect(text).not.toContain(HoverOn);
			expect(text).toContain("[on]");
		},
	);

	it("draws images once both answers say they fit, in either order", async () => {
		for (const answers of [
			[Sixel, Cell],
			[Cell, Sixel],
		]) {
			const t = await settled(terminal());
			const text = frameAfter(t, ...answers);
			expect(text).toContain(Dcs);
			expect(text).toContain(HoverOn);
		}
	});

	it("redraws on a move onto a control, and not along a row with none", async () => {
		const t = await settled(terminal());
		frameAfter(t, Sixel, Cell);
		const before = t.text().length;
		t.stdin.emit("data", `${ESC}[<35;5;${SwitchRow + 1}M`);
		expect(t.text().length).toBe(before);
		t.stdin.emit("data", `${ESC}[<35;5;${SwitchRow}M`);
		const grown = t.text().length;
		expect(grown).toBeGreaterThan(before);
		t.stdin.emit("data", `${ESC}[<35;6;${SwitchRow}M`);
		expect(t.text().length).toBe(grown);
	});

	it("ends the hover when the pane loses focus", async () => {
		const t = await settled(terminal());
		frameAfter(t, Sixel, Cell);
		t.stdin.emit("data", `${ESC}[<35;5;${SwitchRow}M`);
		const grown = t.text().length;
		t.stdin.emit("data", `${ESC}[O`);
		expect(t.text().length).toBeGreaterThan(grown);
	});

	it("takes no hover from motion in a terminal with no images", async () => {
		const t = await settled(terminal());
		const before = t.text().length;
		t.stdin.emit("data", `${ESC}[<35;5;${SwitchRow}M`);
		expect(t.text().length).toBe(before);
	});
});
