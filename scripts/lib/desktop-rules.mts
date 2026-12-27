import crypto from "node:crypto";

// workflow-core#6167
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
export const RUN_BOX_ID = "12298";
export const ADDRESS_BOX_ID = "PART_AutoSuggestBox";
const ADDRESS_BAR_IDS = new Set([ADDRESS_BOX_ID, "PART_BreadcrumbBar"]);
const ADDRESS_BAR_CLASSES = new Set(["Address Band Root", "Breadcrumb Parent"]);

// ruled, workflow-core#6169 Q3
export const MIN_IDLE_MS = 5000;
// guess: untraced, delegated, workflow-core#6206
const SPARSE_NAMED = 5;
// guess: the common near-duplicate cut-off, workflow-core#6206
const DHASH_EQUAL_WITHIN = 4;
// ruled, workflow-core#1045 Q4
const SIGHTINGS_TO_STOP = 3;

// guess: a tree a child reads in one turn, capped where a reply grows past use, workflow-core#6308
export const TREE_CAPS = {
	depth: 8,
	max: 200,
	// measured: claude.ai's chat text and buttons show at 40 and not at 15, workflow-core#8438
	depthCeiling: 40,
	maxCeiling: 400,
};
// guess: deep and wide enough that a dialog's state change shows in the key, workflow-core#6308
export const STATE_CAPS = { depth: 12, max: 400 };

export const PATTERNS = new Set([
	"Invoke",
	"Toggle",
	"SelectionItem",
	"SetValue",
	"ExpandCollapse",
]);

export const STOP_REASONS = [
	"done",
	"repeat_screen",
	"failed_twice",
	"refused_tier",
	"refused_helper",
	"near_limit", // ruling:R8494-1
] as const;

interface Brief {
	type?: string;
	automationId?: string;
	className?: string;
}

export interface WindowFacts {
	process?: string;
	className?: string;
	childIds?: string[];
	focusChain?: Brief[];
	targetChain?: Brief[];
}

export type InputKind = "act" | "click" | "keys";

export function refusal(facts: WindowFacts, kind: InputKind) {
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

const VK: Record<string, number> = {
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
};
for (let i = 1; i <= 12; i++) VK[`f${i}`] = 0x6f + i;
for (let c = 0x41; c <= 0x5a; c++) VK[String.fromCharCode(c + 32)] = c;
for (let c = 0x30; c <= 0x39; c++) VK[String.fromCharCode(c)] = c;
const MODS: Record<string, number> = {
	ctrl: 0x11,
	shift: 0x10,
	alt: 0x12,
};

export function parseKey(
	spec: string,
): { vk: number; mods: number[] } | { why: string } {
	const parts = spec.toLowerCase().split("+");
	const key = parts.pop() ?? "";
	const mods: number[] = [];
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

export interface TreeElement {
	type?: string;
	name?: string;
	automationId?: string;
	enabled?: boolean;
	toggle?: string;
	selected?: boolean;
	expand?: string;
	depth?: number;
}

export function treeKey(elements: TreeElement[]): string {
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

export const isSparse = (elements: TreeElement[]): boolean =>
	elements.filter((e) => (e.name ?? "") !== "").length < SPARSE_NAMED;

const ZERO = BigInt(0);
const ONE = BigInt(1);

export function dHash(gray: number[]): bigint {
	if (gray.length !== 72) throw new Error("a dHash takes 72 gray values");
	let hash = BigInt(0);
	for (let y = 0; y < 8; y++)
		for (let x = 0; x < 8; x++)
			hash =
				(hash << ONE) |
				((gray[y * 9 + x] ?? 0) > (gray[y * 9 + x + 1] ?? 0) ? ONE : ZERO);
	return hash;
}

function hamming(a: bigint, b: bigint): number {
	let x = a ^ b;
	let n = 0;
	while (x) {
		n += Number(x & ONE);
		x >>= ONE;
	}
	return n;
}

export type ScreenState =
	| { kind: "tree"; key: string }
	| { kind: "dhash"; hash: bigint };

function sameState(a: ScreenState, b: ScreenState): boolean {
	if (a.kind === "tree" && b.kind === "tree") return a.key === b.key;
	if (a.kind === "dhash" && b.kind === "dhash")
		return hamming(a.hash, b.hash) <= DHASH_EQUAL_WITHIN;
	return false;
}

export function createStateStore() {
	const seen: { state: ScreenState; sightings: number }[] = [];
	let last: ScreenState | null = null;
	let stopped = false;
	return {
		record(state: ScreenState): { stopped: boolean } {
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
