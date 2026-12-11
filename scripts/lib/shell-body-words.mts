import { escapeRe } from "./regex-group.mts";
import { SPACE } from "./shell-words.js";

const BLANKS = " \t\v\f\r";

const FUNCTION_NAME = /^[A-Za-z_][\w.:-]*$/;

export const COMMAND_OPENING_WORDS = [
	"time",
	"{",
	"!",
	"if",
	"then",
	"else",
	"elif",
	"while",
	"until",
	"do",
	"coproc",
];

export const VARIABLE_LOOPS = ["for", "select"];
export const LOOP_BODIES = ["do", "{"];

export const TIME_OPTIONS = ["-p", "--"];

const TIME_OPTION_TAIL = TIME_OPTIONS.map(
	(option) => `(?:[ \\t]+${escapeRe(option)})?`,
).join("");

export const buildCommandOpenerAlternation = (
	extra: readonly string[],
): string =>
	[...COMMAND_OPENING_WORDS, ...extra]
		.map((word) =>
			word === "time" ? `time${TIME_OPTION_TAIL}` : escapeRe(word),
		)
		.join("|");

export const NAMED_COPROC_SOURCE = `coproc[${SPACE}]+(?:\\\\[^]|\`[^\`]*\`|[^${SPACE};&|()<>\`\\\\])+`;

export const REDIRECT_START = /[<>]|&>/;

const isRedirectStart = (c: string, next: string): boolean =>
	(c + next).search(REDIRECT_START) === 0;

type Next = "command" | "coproc" | "compound" | "name" | "argument";

const WORD_AFTER: Readonly<Record<Next, Next>> = {
	command: "argument",
	coproc: "compound",
	compound: "argument",
	name: "command",
	argument: "argument",
};

const COMMAND_STARTS: readonly Next[] = ["command", "coproc"];

const COMMAND_PLACES: readonly Next[] = [...COMMAND_STARTS, "compound"];

type LoopHeader = "none" | "opener" | "variable";

type ParenRole = "body" | "pattern";

interface PatternState {
	at: "pattern";
	atStart: boolean;
}

type CaseState =
	| { at: "header"; subjectRead: boolean }
	| PatternState
	| { at: "arm" };

const buildPatternStart = (): PatternState => ({
	at: "pattern",
	atStart: true,
});

export class BodyWords {
	cases: CaseState[] = [];
	word = "";
	bare = true;
	next: Next = "command";
	timeOptions: readonly string[] = [];
	defining = false;
	named = false;
	inComment = false;
	arithmetic = false;
	loopHeader: LoopHeader = "none";

	clone(): BodyWords {
		return Object.assign(new BodyWords(), {
			...this,
			cases: this.cases.map((c) => ({ ...c })),
		});
	}

	ownCase(): CaseState | undefined {
		return this.cases.at(-1);
	}

	setCase(state: CaseState): void {
		this.cases[this.cases.length - 1] = state;
	}

	feed(text: string): void {
		for (let j = 0; j < text.length && !this.inComment; j++) {
			const c = text.charAt(j);
			if (c === "#" && !this.word && !this.arithmetic) this.inComment = true;
			else if (BLANKS.includes(c)) this.endWord();
			else if (this.isEsacBeforeRedirect(c, text.charAt(j + 1))) {
				this.endWord();
				j--;
			} else if (";&|".includes(c) && !this.isRedirect(c, text.charAt(j + 1)))
				j += this.feedOperator(text, j);
			else this.word += c;
		}
	}

	isEsacBeforeRedirect(c: string, next: string): boolean {
		return this.word === "esac" && this.bare && isRedirectStart(c, next);
	}

	isRedirect(c: string, next: string): boolean {
		return /[<>]$/.test(this.word) || isRedirectStart(c, next);
	}

	markQuoted(c: string): void {
		this.word += c;
		this.bare = false;
	}

	resetWord(): void {
		this.word = "";
		this.bare = true;
	}

	isAtCommandLevel(): boolean {
		const own = this.ownCase();
		return !own || own.at === "arm";
	}

	isCommandPlace(): boolean {
		return (
			!this.word &&
			this.isAtCommandLevel() &&
			COMMAND_PLACES.includes(this.next)
		);
	}

	endWord(newline = false): void {
		const { word, bare } = this;
		this.resetWord();
		if (word) this.takeWord(bare ? word : null);
		if (newline) this.endLine();
	}

	endLine(): void {
		this.inComment = false;
		this.named = false;
		this.loopHeader = "none";
		if (this.isAtCommandLevel()) this.next = "command";
	}

	takeWord(word: string | null): void {
		const own = this.ownCase();
		if (own?.at === "header") this.takeHeaderWord(own.subjectRead, word);
		else if (own?.at === "pattern") this.takePatternWord(own, word);
		else this.takeCommandWord(word);
	}

	takeHeaderWord(subjectRead: boolean, word: string | null): void {
		this.setCase(
			subjectRead && word === "in"
				? buildPatternStart()
				: { at: "header", subjectRead: true },
		);
	}

	takePatternWord(own: PatternState, word: string | null): void {
		if (own.atStart && word === "esac") this.closeCase();
		else this.setCase({ at: "pattern", atStart: false });
	}

	takeCommandWord(word: string | null): void {
		const { next, timeOptions, loopHeader } = this;
		const atCommand = COMMAND_STARTS.includes(next);
		this.named = atCommand && FUNCTION_NAME.test(word ?? "");
		this.next = WORD_AFTER[next];
		this.timeOptions = [];
		this.takeLoopHeaderWord(loopHeader, word);
		if (!atCommand || word === null) return;
		const option = timeOptions.indexOf(word);
		if (option >= 0) {
			this.next = "command";
			this.timeOptions = timeOptions.slice(option + 1);
		} else if (word === "case")
			this.cases.push({ at: "header", subjectRead: false });
		else if (word === "esac" && this.ownCase()) this.closeCase();
		else if (word === "function") this.next = "name";
		else if (VARIABLE_LOOPS.includes(word)) this.loopHeader = "opener";
		else if (COMMAND_OPENING_WORDS.includes(word)) {
			this.next = word === "coproc" ? "coproc" : "command";
			if (word === "time") this.timeOptions = TIME_OPTIONS;
		}
	}

	takeLoopHeaderWord(previous: LoopHeader, word: string | null): void {
		this.loopHeader = previous === "opener" ? "variable" : "none";
		if (previous === "variable" && LOOP_BODIES.includes(word ?? ""))
			this.next = "command";
	}

	closeCase(): void {
		this.cases.pop();
		this.next = "argument";
	}

	feedOperator(text: string, j: number): number {
		this.endWord();
		this.named = false;
		this.loopHeader = "none";
		const own = this.ownCase();
		if (own?.at === "pattern") return 0;
		const run = /^;;&?|^;&/.exec(text.slice(j))?.[0];
		if (own?.at === "arm" && run) {
			this.setCase(buildPatternStart());
			return run.length - 1;
		}
		if (this.isAtCommandLevel()) this.next = "command";
		return 0;
	}

	feedOpenParen(): ParenRole {
		if (this.loopHeader === "opener" && !this.word)
			this.loopHeader = "variable";
		const own = this.ownCase();
		if (own?.at === "pattern") {
			const leading = own.atStart && !this.word;
			this.setCase({ at: "pattern", atStart: false });
			if (leading) return "pattern";
		}
		this.defining = this.word
			? this.next === "command" && this.bare && FUNCTION_NAME.test(this.word)
			: this.named;
		if (this.word) this.bare = false;
		else this.next = "argument";
		return "body";
	}

	feedChildClose(): void {
		if (!this.defining) return;
		this.defining = false;
		this.next = "command";
		this.resetWord();
	}

	feedCloseParen(): ParenRole {
		this.endWord();
		if (this.ownCase()?.at !== "pattern") return "body";
		this.setCase({ at: "arm" });
		this.next = "command";
		return "pattern";
	}
}
