const BLANKS = " \t\v\f\r";

const FUNCTION_NAME = /^[A-Za-z_][\w.:-]*$/;

export const RESERVED_WORDS = [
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
	commandNext = true;
	nameNext = false;
	defining = false;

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

	read(text: string): void {
		for (let j = 0; j < text.length; j++) {
			const c = text.charAt(j);
			if (BLANKS.includes(c)) this.endWord();
			else if (";&|".includes(c) && !this.isRedirect(c, text.charAt(j + 1)))
				j += this.readOperator(text, j);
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
		const own = this.ownCase();
		if (newline && (!own || own.at === "arm")) this.commandNext = true;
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
		if (this.nameNext) {
			this.nameNext = false;
			this.commandNext = true;
			return;
		}
		const command = this.commandNext;
		this.commandNext = false;
		if (!command || word === null) return;
		if (word === "case") this.cases.push({ at: "header", subjectRead: false });
		else if (word === "esac" && this.ownCase()) this.closeCase();
		else if (word === "function") this.nameNext = true;
		else this.commandNext = RESERVED_WORDS.includes(word);
	}

	closeCase(): void {
		this.cases.pop();
		this.commandNext = false;
	}

	readOperator(text: string, j: number): number {
		this.endWord();
		const own = this.ownCase();
		if (own?.at === "pattern") return 0;
		const run = /^;;&?|^;&/.exec(text.slice(j))?.[0];
		if (own?.at === "arm" && run) {
			this.setCase(patternStart());
			return run.length - 1;
		}
		if (!own || own.at === "arm") this.commandNext = true;
		return 0;
	}

	readOpenParen(): boolean {
		const own = this.ownCase();
		if (own?.at === "pattern") {
			const leading = own.atStart && !this.word;
			own.atStart = false;
			if (leading) return false;
		}
		this.defining =
			this.commandNext && this.bare && FUNCTION_NAME.test(this.word);
		if (this.word) this.bare = false;
		else this.commandNext = false;
		return true;
	}

	readChildClose(): void {
		if (!this.defining) return;
		this.defining = false;
		this.word = "";
		this.bare = true;
	}

	readCloseParen(): boolean {
		this.endWord();
		if (this.ownCase()?.at !== "pattern") return false;
		this.setCase({ at: "arm" });
		this.commandNext = true;
		return true;
	}
}
