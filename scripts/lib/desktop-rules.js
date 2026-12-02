const crypto = require("node:crypto");

// #6167
const REFUSED_PROCESSES = new Set([
	"windowsterminal.exe",
	"openconsole.exe",
	"conhost.exe",
	"powershell.exe",
	"pwsh.exe",
	"cmd.exe",
	"wsl.exe",
	"consent.exe",
]);
const REFUSED_CLASSES = new Set([
	"CASCADIA_HOSTING_WINDOW_CLASS",
	"ConsoleWindowClass",
	"Credential Dialog Xaml Host",
]);
const RUN_BOX_ID = "12298";
const ADDRESS_BAR_IDS = new Set(["PART_AutoSuggestBox", "PART_BreadcrumbBar"]);
const ADDRESS_BAR_CLASSES = new Set(["Address Band Root", "Breadcrumb Parent"]);

// #6169
const MIN_IDLE_MS = 5000;
// #6206
const SPARSE_NAMED = 5;
// #6206
const DHASH_EQUAL_WITHIN = 4;
const SIGHTINGS_TO_STOP = 3;

const TREE_CAPS = { depth: 8, max: 200, depthCeiling: 15, maxCeiling: 400 };
const STATE_CAPS = { depth: 12, max: 400 };

const PATTERNS = new Set([
	"Invoke",
	"Toggle",
	"SelectionItem",
	"SetValue",
	"ExpandCollapse",
]);

const STOP_REASONS = /** @type {const} */ ([
	"done",
	"repeat_screen",
	"failed_twice",
	"refused_tier",
	"refused_helper",
]);

/**
 * @typedef {{type?: string, automationId?: string, className?: string}} Brief
 * @typedef {{process?: string, className?: string, childIds?: string[],
 *   focusChain?: Brief[], targetChain?: Brief[]}} WindowFacts
 */

/**
 * @param {WindowFacts} facts
 * @param {"act" | "click" | "keys"} kind
 * @returns {string | null}
 */
function refusal(facts, kind) {
	const proc = (facts.process ?? "").toLowerCase();
	if (REFUSED_PROCESSES.has(proc))
		return `${facts.process} windows take no input from the helper`;
	if (REFUSED_CLASSES.has(facts.className ?? ""))
		return `${facts.className} windows take no input from the helper`;
	if (
		proc === "explorer.exe" &&
		facts.className === "#32770" &&
		(facts.childIds ?? []).includes(RUN_BOX_ID)
	)
		return "the Run dialog takes no input from the helper";
	const chain = (kind === "keys" ? facts.focusChain : facts.targetChain) ?? [];
	if (
		proc === "explorer.exe" &&
		chain.some(
			(e) =>
				ADDRESS_BAR_IDS.has(e.automationId ?? "") ||
				ADDRESS_BAR_CLASSES.has(e.className ?? ""),
		)
	)
		return "Explorer's address bar takes no input from the helper";
	return null;
}

const VK = /** @type {Record<string, number>} */ ({
	enter: 0x0d,
	tab: 0x09,
	escape: 0x1b,
	esc: 0x1b,
	space: 0x20,
	backspace: 0x08,
	delete: 0x2e,
	up: 0x26,
	down: 0x28,
	left: 0x25,
	right: 0x27,
	home: 0x24,
	end: 0x23,
	pageup: 0x21,
	pagedown: 0x22,
});
for (let i = 1; i <= 12; i++) VK[`f${i}`] = 0x6f + i;
for (let c = 0x41; c <= 0x5a; c++) VK[String.fromCharCode(c + 32)] = c;
for (let c = 0x30; c <= 0x39; c++) VK[String.fromCharCode(c)] = c;
const MODS = /** @type {Record<string, number>} */ ({
	ctrl: 0x11,
	shift: 0x10,
	alt: 0x12,
});

/**
 * @param {string} spec
 * @returns {{vk: number, mods: number[]} | {why: string}}
 */
function parseKey(spec) {
	const parts = spec.toLowerCase().split("+");
	const key = parts.pop() ?? "";
	const mods = [];
	for (const m of parts) {
		const vk = MODS[m];
		if (vk === undefined)
			return { why: `'${m}' is not a modifier: ctrl, shift or alt` };
		mods.push(vk);
	}
	const vk = VK[key];
	if (vk === undefined)
		return { why: `'${key}' is not a key the helper presses` };
	return { vk, mods };
}

/**
 * @typedef {{type?: string, name?: string, automationId?: string,
 *   enabled?: boolean, toggle?: string, selected?: boolean, expand?: string,
 *   depth?: number}} TreeElement
 */

/**
 * @param {TreeElement[]} elements
 */
function treeKey(elements) {
	const lines = elements.map((e) =>
		JSON.stringify([
			e.depth ?? 0,
			e.type ?? "",
			e.name ?? "",
			e.automationId ?? "",
			e.enabled ?? null,
			e.toggle ?? null,
			e.selected ?? null,
			e.expand ?? null,
		]),
	);
	return crypto.createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** @param {TreeElement[]} elements */
const isSparse = (elements) =>
	elements.filter((e) => (e.name ?? "") !== "").length < SPARSE_NAMED;

const ZERO = BigInt(0);
const ONE = BigInt(1);

/**
 * @param {number[]} gray
 */
function dHash(gray) {
	if (gray.length !== 72) throw new Error("a dHash takes 72 gray values");
	let hash = BigInt(0);
	for (let y = 0; y < 8; y++)
		for (let x = 0; x < 8; x++)
			hash =
				(hash << ONE) |
				((gray[y * 9 + x] ?? 0) > (gray[y * 9 + x + 1] ?? 0) ? ONE : ZERO);
	return hash;
}

/** @param {bigint} a @param {bigint} b */
function hamming(a, b) {
	let x = a ^ b;
	let n = 0;
	while (x) {
		n += Number(x & ONE);
		x >>= ONE;
	}
	return n;
}

/** @typedef {{kind: "tree", key: string} | {kind: "dhash", hash: bigint}} ScreenState */

/** @param {ScreenState} a @param {ScreenState} b */
function sameState(a, b) {
	if (a.kind === "tree" && b.kind === "tree") return a.key === b.key;
	if (a.kind === "dhash" && b.kind === "dhash")
		return hamming(a.hash, b.hash) <= DHASH_EQUAL_WITHIN;
	return false;
}

function createStateStore() {
	/** @type {{state: ScreenState, sightings: number}[]} */
	const seen = [];
	/** @type {ScreenState | null} */
	let last = null;
	let stopped = false;
	return {
		/** @param {ScreenState} state */
		record(state) {
			if (stopped) return { stopped };
			if (last && sameState(last, state)) return { stopped };
			last = state;
			const hit = seen.find((s) => sameState(s.state, state));
			if (hit) hit.sightings++;
			else seen.push({ state, sightings: 1 });
			stopped = (hit?.sightings ?? 1) >= SIGHTINGS_TO_STOP;
			return { stopped };
		},
		get stopped() {
			return stopped;
		},
	};
}

module.exports = {
	MIN_IDLE_MS,
	PATTERNS,
	SPARSE_NAMED,
	STATE_CAPS,
	STOP_REASONS,
	TREE_CAPS,
	createStateStore,
	dHash,
	hamming,
	isSparse,
	parseKey,
	refusal,
	sameState,
	treeKey,
};
