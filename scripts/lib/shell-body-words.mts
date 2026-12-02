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

export const TIME_OPTIONS = ["-p", "--"];

type Next = "command" | "name" | "argument";

type ParenRole = "body" | "pattern";

interface PatternState {
	at: "pattern";
	atStart: boolean;
}

type CaseState =
	| { at: "header"; subjectRead: boolean }
	| PatternState
	| { at: "arm" };

const patternStart = (): PatternState => ({ at: "pattern", atStart: true });

export class BodyWords {
	cases: CaseState[] = [];
	word = "";
	bare = true;
	next: Next = "command";
	timeOptions: readonly string[] = [];
	defining = false;
	named = false;
	inComment = false;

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
			if (c === "#" && !this.word) this.inComment = true;
			else if (BLANKS.includes(c)) this.endWord();
			else if (";&|".includes(c) && !this.isRedirect(c, text.charAt(j + 1)))
				j += this.feedOperator(text, j);
			else this.word += c;
		}
	}

	isRedirect(c: string, next: string): boolean {
		return /[<>]$/.test(this.word) || (c === "&" && next === ">");
	}

	markQuoted(c: string): void {
		this.word += c;
		this.bare = false;
	}

	endWord(newline = false): void {
		const { word, bare } = this;
		this.word = "";
		this.bare = true;
		if (word) this.takeWord(bare ? word : null);
		if (newline) this.endLine();
	}

	endLine(): void {
		this.inComment = false;
		this.named = false;
		const own = this.ownCase();
		if (!own || own.at === "arm") this.next = "command";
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
				? patternStart()
				: { at: "header", subjectRead: true },
		);
	}

	takePatternWord(own: PatternState, word: string | null): void {
		if (own.atStart && word === "esac") this.closeCase();
		else own.atStart = false;
	}

	takeCommandWord(word: string | null): void {
		const { next, timeOptions } = this;
		this.named = next === "command" && FUNCTION_NAME.test(word ?? "");
		this.next = next === "name" ? "command" : "argument";
		this.timeOptions = [];
		if (next !== "command" || word === null) return;
		const option = timeOptions.indexOf(word);
		if (option >= 0) {
			this.next = "command";
			this.timeOptions = timeOptions.slice(option + 1);
		} else if (word === "case")
			this.cases.push({ at: "header", subjectRead: false });
		else if (word === "esac" && this.ownCase()) this.closeCase();
		else if (word === "function") this.next = "name";
		else if (COMMAND_OPENING_WORDS.includes(word)) {
			this.next = "command";
			if (word === "time") this.timeOptions = TIME_OPTIONS;
		}
	}

	closeCase(): void {
		this.cases.pop();
		this.next = "argument";
	}

	feedOperator(text: string, j: number): number {
		this.endWord();
		this.named = false;
		const own = this.ownCase();
		if (own?.at === "pattern") return 0;
		const run = /^;;&?|^;&/.exec(text.slice(j))?.[0];
		if (own?.at === "arm" && run) {
			this.setCase(patternStart());
			return run.length - 1;
		}
		if (!own || own.at === "arm") this.next = "command";
		return 0;
	}

	feedOpenParen(): ParenRole {
		const own = this.ownCase();
		if (own?.at === "pattern") {
			const leading = own.atStart && !this.word;
			own.atStart = false;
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
		this.word = "";
		this.bare = true;
	}

	feedCloseParen(): ParenRole {
		this.endWord();
		if (this.ownCase()?.at !== "pattern") return "body";
		this.setCase({ at: "arm" });
		this.next = "command";
		return "pattern";
	}
}
