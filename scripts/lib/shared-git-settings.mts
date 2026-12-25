import fs from "node:fs";
import path from "node:path";
import { caught, readLogged } from "./caught.js";
import { dataOrThrow, readText } from "./file-read.js";
import { execGit, gitOutcome, HOOK_GIT_TIMEOUT_MS } from "./git.js";
import { HUSKY_LOOKUP, pinHooks, readShim, shimPaths } from "./husky-shim.js";
import { checkoutOfCommonDir } from "./main-checkout.js";
import { MAIN_REF } from "./main-ref.js";
import { scriptPath } from "./script-path.js";
import { shellQuote } from "./sh-quote.mts";

type Log = (what: string) => void;

export interface Finding {
	name: string;
	text: string;
	isStanding: boolean;
}

interface SharedRepo {
	common: string;
	checkout: string;
	config: string;
}

const ADOPTER_HOOKS = ".husky";
const INSTALLED = /^[ \t]*\[merge "registry-anchors"\]/m;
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

function readHooksPath(repo: SharedRepo, pin: string): string {
	const lines = readConfig(repo).match(HOOKS_LINES) ?? [];
	const [key = "", ...value] = lines[0]?.split("=") ?? [];
	const isPlainPin =
		lines.length === 1 &&
		key.trim().toLowerCase() === "hookspath" &&
		value.join("=").trim() === pin;
	return isPlainPin ? pin : askGit(repo, "--get", "core.hooksPath");
}

const readConfig = ({ config }: SharedRepo): string =>
	dataOrThrow(readText(config)) ?? "";

function settle(
	name: string,
	found: string,
	repair: string,
	{ act, isRight }: { act: () => void; isRight: () => boolean },
): Finding | null {
	try {
		act();
	} catch (e) {
		if (isRight()) return null;
		return {
			name,
			text: `${found} Putting it back failed: ${caught(e).message.trim()} Run: ${repair}`,
			isStanding: true,
		};
	}
	return { name, text: `${found} Put back.`, isStanding: false };
}

function restoreBare(repo: SharedRepo): Finding | null {
	if (!readBare(repo)) return null;
	return settle(
		"core.bare",
		`core.bare read true, so git in ${repo.checkout} refused every command that needs its files.`,
		`git config --file ${shellQuote(repo.config)} --replace-all core.bare false`,
		{
			act: () => {
				execGit(
					[
						"config",
						"--file",
						repo.config,
						"--replace-all",
						"core.bare",
						"false",
					],
					{
						cwd: repo.common,
						stdio: ["ignore", "pipe", "pipe"],
						timeout: HOOK_GIT_TIMEOUT_MS,
					},
				);
			},
			isRight: () => !readBare(repo),
		},
	);
}

function restoreHooksPath(repo: SharedRepo): Finding | null {
	const { hooks, shim } = shimPaths(repo.common);
	const { state } = readShim(shim);
	if (state === "absent") return null;
	if (state !== "own" && !INSTALLED.test(readConfig(repo))) return null;
	const isKept = (at: string) => at === hooks || at === ADOPTER_HOOKS;
	const found = readHooksPath(repo, hooks);
	if (isKept(found)) return null;
	return settle(
		"core.hooksPath",
		`core.hooksPath read "${found}", not ${hooks}, so a commit or push in a linked worktree could run no git hook.`,
		`node ${scriptPath("install-hooks.js")}`,
		{
			act: () => {
				if (
					pinHooks(repo.common, { timeout: HOOK_GIT_TIMEOUT_MS }) === "unknown"
				)
					throw new Error(
						`${shim} no longer carries husky's hook lookup \`${HUSKY_LOOKUP}\`.`,
					);
			},
			isRight: () => isKept(readHooksPath(repo, hooks)),
		},
	);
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
		name: "HEAD",
		text: `HEAD reads "${head}", not \`ref: ${MAIN_REF}\`, so ${repo.checkout} is off main. Nothing was changed. Its repair is the founder's to run, since the main checkout takes no HEAD move from a session: ${repair}.`,
		isStanding: true,
	};
}

function judgeMain(repo: SharedRepo): Finding | null {
	const main = readMain(repo);
	if (main === null || COMMIT_ID.test(main)) return null;
	return {
		name: "main",
		text: `${path.join(repo.common, MAIN_REF)} ${main === "" ? "is empty" : `reads "${main}", which is no commit id`}, so main names no commit. Nothing was changed. Run: node ${scriptPath("repair-main.js")}`,
		isStanding: true,
	};
}

export function checkSharedGit(common: string, log: Log): Finding[] {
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
