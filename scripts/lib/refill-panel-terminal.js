const {
	POLL_MS,
	buildFrame,
	findHoverCell,
	createPanel,
} = require("./refill-panel.js");
const { ESC, createInputReader } = require("./refill-panel-input.js");
const {
	DEFAULT_COLUMNS,
	DEFAULT_ROWS,
	ESCAPE_WAIT_MS,
	holdTerminal,
} = require("./terminal-hold.js");

const ASK_CAPABILITIES = `${ESC}[c${ESC}[16t`;
const SCREEN_ON = `${ESC}[?1049h${ESC}[?25l${ESC}[?1000h${ESC}[?1006h${ESC}[?1004h${ESC}[?2004h${ASK_CAPABILITIES}`;
const HOVER_ON = `${ESC}[?1003h`;
const SCREEN_OFF = `${ESC}[?1004l${ESC}[?1003l${ESC}[?2004l${ESC}[?1006l${ESC}[?1000l${ESC}[?25h${ESC}[?1049l`;
const CLEAR = `${ESC}[2J`;

// guess, #3873
const WATCH_MS = 1000;

/**
 * @param {{pid: number,
 *   stdin: import("./terminal-hold.js").TerminalInput,
 *   stdout: import("./terminal-hold.js").TerminalOutput,
 *   proc: Pick<import("node:events").EventEmitter, "on"> & {exit: (code: number) => void},
 *   run: import("./refill-panel.js").Runner,
 *   runBurn: import("./refill-panel.js").Runner,
 *   resolveTopic: import("./refill-panel.js").TopicResolver,
 *   returnFocus: import("./refill-panel.js").FocusReturner,
 *   isAlive: (pid: number) => boolean, now: () => number,
 *   readMoved: () => string|null, isBusy: () => boolean,
 *   exec: (program: string) => void, log: (line: string) => void,
 *   reportCrash: (err: unknown) => void}} io
 */
function openPanel({
	pid,
	stdin,
	stdout,
	proc,
	run,
	runBurn,
	resolveTopic,
	returnFocus,
	isAlive,
	now,
	readMoved,
	isBusy,
	exec,
	log,
	reportCrash,
}) {
	const { crash, isRestored } = holdTerminal({
		stdin,
		stdout,
		proc,
		screenOn: SCREEN_ON,
		screenOff: SCREEN_OFF,
		reportCrash,
	});

	const height = () => stdout.rows ?? DEFAULT_ROWS;
	const columns = () => stdout.columns ?? DEFAULT_COLUMNS;
	/** @type {Set<string>} */
	const capabilities = new Set();
	let imagesFit = false;
	/** @type {import("./refill-panel-input.js").Cell|null} */
	let hover = null;
	/** @param {string[]} answered */
	const takeCapabilities = (answered) => {
		for (const capability of answered) capabilities.add(capability);
		if (imagesFit || !capabilities.has("sixel")) return;
		if (!capabilities.has("cell10x20")) return;
		imagesFit = true;
		stdout.write(HOVER_ON);
		draw();
	};
	/** @param {import("./refill-panel-input.js").Cell|null} cell */
	const moveHover = (cell) => {
		const next =
			imagesFit && cell !== null
				? findHoverCell(
						panel.buildViewRows(),
						cell,
						height(),
						panel.view.scroll,
					)
				: null;
		if (next?.row === hover?.row && next?.column === hover?.column) return;
		hover = next;
		draw();
	};
	const draw = () => {
		if (!isRestored())
			stdout.write(
				buildFrame(panel.buildViewRows(), columns(), height(), {
					images: imagesFit,
					hover,
					scroll: panel.view.scroll,
				}),
			);
	};
	const panel = createPanel({
		run,
		runBurn,
		now,
		resolveTopic,
		returnFocus,
		height,
		columns,
		onChange: draw,
	});
	const input = createInputReader();
	/** @type {NodeJS.Timeout|undefined} */
	let escapeWait;
	/** @param {import("./refill-panel-input.js").Key[]} keys */
	const pressKeys = (keys) => {
		for (const key of keys) panel.pressKey(key).catch(crash);
	};
	/** @param {{clicks: import("./refill-panel-input.js").Cell[], missed: boolean, wheel: number}} read */
	const takeButtons = ({ clicks, missed, wheel }) => {
		for (const cell of clicks) panel.click(cell).catch(crash);
		if (missed) panel.missClick().catch(crash);
		if (wheel !== 0) panel.scrollBy(wheel);
	};

	draw();

	stdin.on("data", (/** @type {string} */ chunk) => {
		clearTimeout(escapeWait);
		const {
			moves,
			keys,
			capabilities: answered,
			focusGained,
			focusLost,
			interrupted,
			held,
			...buttons
		} = input.read(chunk);
		if (interrupted) {
			proc.exit(0);
			return;
		}
		takeCapabilities(answered);
		const [lastMove] = moves.slice(-1);
		if (lastMove !== undefined) moveHover(lastMove);
		if (focusLost) {
			moveHover(null);
			panel.loseFocus();
		}
		if (focusGained) panel.takeFocus();
		takeButtons(buttons);
		pressKeys(keys);
		if (held)
			escapeWait = setTimeout(() => pressKeys(input.flush()), ESCAPE_WAIT_MS);
	});
	stdout.on("resize", () => {
		stdout.write(CLEAR);
		draw();
	});
	/** @type {string|null} */
	let refused = null;
	let moving = false;
	/** @param {string} program */
	const handOver = (program) => {
		stdin.setRawMode(false);
		stdout.write(SCREEN_OFF);
		try {
			exec(program);
		} catch (err) {
			refused = program;
			stdin.setRawMode(true);
			stdout.write(SCREEN_ON);
			draw();
			log(
				`refill-panel: staying on this panel's code, ${program} would not run: ${err instanceof Error ? err.message : err}`,
			);
		}
	};
	const poll = () => {
		if (!moving) panel.refreshStatus().catch(crash);
	};
	poll();
	setInterval(poll, POLL_MS);
	setInterval(() => {
		if (!isAlive(pid)) {
			proc.exit(0);
			return;
		}
		const moved = readMoved();
		moving = moved !== null && moved !== refused;
		if (!moving || isBusy()) return;
		moving = false;
		handOver(/** @type {string} */ (moved));
	}, WATCH_MS);
}

module.exports = { openPanel };
