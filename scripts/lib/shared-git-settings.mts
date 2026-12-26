import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

const require = createRequire(import.meta.url);
// #8585
const { caught, orFallback, readLogged }: typeof import("./caught.js") =
	require("./caught.js");
const { dataOrThrow, readText }: typeof import("./file-read.js") =
	require("./file-read.js");
const { gitOutcome, HOOK_GIT_TIMEOUT_MS }: typeof import("./git.js") =
	require("./git.js");
const {
	ADOPTER_HOOKS,
	ANCHORS_SECTION,
	HUSKY_LOOKUP,
	hasHookShim,
	pinHooks,
	readShim,
	shimPaths,
	writeSetting,
}: typeof import("./husky-shim.js") = require("./husky-shim.js");
const { checkoutOfCommonDir }: typeof import("./main-checkout.js") =
	require("./main-checkout.js");
const { MAIN_REF }: typeof import("./main-ref.js") = require("./main-ref.js");
const { scriptPath }: typeof import("./script-path.js") =
	require("./script-path.js");

type Log = (what: string) => void;

export interface Finding {
	text: string;
	since?: string;
	isStanding: boolean;
}

interface SharedRepo {
	common: string;
	checkout: string;
	config: string;
}

const STOCK_HOOKS_LINE = /^.*\bhookspath\b.*[ \t="]\.husky\/_"?[ \t\r]*$/im;
const BARE_LINES = /^.*\bbare\b.*$/gim;
const BARE_FALSE = /^[ \t]*bare[ \t]*=[ \t]*false[ \t\r]*$/i;
const HOOKS_LINES = /^.*\bhookspath\b.*$/gim;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NAMES_A_HEAD = /^(?:ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})$/;

function askGit({ common, config }: SharedRepo, ...args: string[]): string {
	const r = gitOutcome(
		["config", "--file", config, ...args],
		[1],
		common,
		HOOK_GIT_TIMEOUT_MS,
	);
	if (!r.ok) throw new Error(`git config ${args.join(" ")}: ${r.why}`);
	return r.out.trim();
}

function readBare(repo: SharedRepo): boolean {
	const lines = readConfig(repo).match(BARE_LINES) ?? [];
	return (
		!lines.every((l) => BARE_FALSE.test(l)) &&
		askGit(repo, "--type=bool", "--get", "core.bare") === "true"
	);
}

function readHooksPath(repo: SharedRepo, plain: string[]): string {
	const lines = readConfig(repo).match(HOOKS_LINES) ?? [];
	const [key = "", ...rest] = lines[0]?.split("=") ?? [];
	const value = rest.join("=").trim();
	const isPlain =
		lines.length === 1 &&
		key.trim().toLowerCase() === "hookspath" &&
		plain.includes(value);
	return isPlain ? value : askGit(repo, "--get", "core.hooksPath");
}

const readConfig = ({ config }: SharedRepo): string =>
	dataOrThrow(readText(config)) ?? "";

interface Restore {
	found: string;
	repair: string;
	act: () => void;
	isRight: () => boolean;
}

function settle({ found, repair, act, isRight }: Restore): Finding | null {
	try {
		act();
	} catch (e) {
		if (orFallback(isRight, false)) return null;
		return {
			text: `${found} Putting it back failed: ${caught(e).message.trim()} Run: ${repair}`,
			isStanding: true,
		};
	}
	return { text: `${found} Put back.`, isStanding: false };
}

const buildWrite = (repo: SharedRepo, key: string, value: string) => ({
	repair: `git config --file ${shellQuote(repo.config)} --replace-all ${key} ${value}`,
	act: () => {
		writeSetting(repo.common, [key, value], HOOK_GIT_TIMEOUT_MS);
	},
});

function restoreBare(repo: SharedRepo): Finding | null {
	if (!readBare(repo)) return null;
	return settle({
		found: `core.bare read true, so git in ${repo.checkout} refused every command that needs its files.`,
		...buildWrite(repo, "core.bare", "false"),
		isRight: () => !readBare(repo),
	});
}

interface HooksPin {
	at: string;
	repair: string;
	act: () => void;
}

function pickHooksPin(repo: SharedRepo): HooksPin | null {
	const { hooks, shim } = shimPaths(repo.common);
	const { state } = readShim(shim);
	const text = readConfig(repo);
	if (state === "own" || (state !== "absent" && text.includes(ANCHORS_SECTION)))
		return {
			at: hooks,
			repair: `node ${scriptPath("install-hooks.js")}`,
			act: () => {
				if (
					pinHooks(repo.common, { timeout: HOOK_GIT_TIMEOUT_MS }) === "unknown"
				)
					throw new Error(
						`${shim} no longer carries husky's hook lookup \`${HUSKY_LOOKUP}\`.`,
					);
			},
		};
	if (STOCK_HOOKS_LINE.test(text) && hasHookShim(repo.common))
		return {
			at: ADOPTER_HOOKS,
			...buildWrite(repo, "core.hooksPath", ADOPTER_HOOKS),
		};
	return null;
}

function restoreHooksPath(repo: SharedRepo): Finding | null {
	const pin = pickHooksPin(repo);
	if (pin === null) return null;
	const { at, repair, act } = pin;
	const kept = [at, ADOPTER_HOOKS];
	const found = readHooksPath(repo, kept);
	if (kept.includes(found)) return null;
	return settle({
		found: `core.hooksPath read "${found}", not ${at}, so a commit or push in a linked worktree could run no git hook.`,
		repair,
		act,
		isRight: () => kept.includes(readHooksPath(repo, kept)),
	});
}

const readMain = ({ common }: SharedRepo): string | null =>
	dataOrThrow(readText(path.join(common, MAIN_REF)))?.trim() ?? null;

const hasPackedMain = ({ common }: SharedRepo): boolean =>
	(dataOrThrow(readText(path.join(common, "packed-refs"))) ?? "").includes(
		` ${MAIN_REF}\n`,
	);

function judgeHead(repo: SharedRepo): Finding | null {
	const file = path.join(repo.common, "HEAD");
	const head = (dataOrThrow(readText(file)) ?? "").trim();
	if (head === `ref: ${MAIN_REF}`) return null;
	if (readMain(repo) === null && !hasPackedMain(repo)) return null;
	const repair = NAMES_A_HEAD.test(head)
		? `\`git -C ${shellQuote(repo.checkout)} switch main\``
		: `write the one line \`ref: ${MAIN_REF}\` into ${file}`;
	return {
		since: file,
		text: `HEAD reads "${head}", not \`ref: ${MAIN_REF}\`, so ${repo.checkout} is off main. Nothing was changed. Its repair is the founder's to run, since the main checkout takes no HEAD move from a session: ${repair}.`,
		isStanding: true,
	};
}

function judgeMain(repo: SharedRepo): Finding | null {
	const main = readMain(repo);
	if (main === null || COMMIT_ID.test(main)) return null;
	const file = path.join(repo.common, MAIN_REF);
	return {
		since: file,
		text: `${file} ${main === "" ? "is empty" : `reads "${main}", which is no commit id`}, so main names no commit. Nothing was changed. Run: node ${scriptPath("repair-main.js")}`,
		isStanding: true,
	};
}

export function restoreSharedGit(common: string, log: Log): Finding[] {
	const checkout = checkoutOfCommonDir(common);
	if (checkout === null || !fs.existsSync(path.join(common, "index")))
		return [];
	const repo = { common, checkout, config: path.join(common, "config") };
	return [restoreBare, restoreHooksPath, judgeHead, judgeMain].flatMap(
		(check) =>
			readLogged(log, `${check.name} of the shared git settings`, () =>
				check(repo),
			) ?? [],
	);
}
