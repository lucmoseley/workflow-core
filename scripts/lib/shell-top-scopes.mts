import { BodyWords } from "./shell-body-words.mts";

export const ARRAY_ASSIGN_END =
	/(?:^|[\s;&|()])[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=$/;

const SUBSTITUTION_OPENER_END = /[$<>`]$/;

interface ClosedSubstitution {
	start: number;
	bodyStart: number;
	end: number;
}

interface ScopeOpening {
	openedAt: number | null;
	substitution: boolean;
}

type Scope =
	| (ScopeOpening & { kind: "array" })
	| (ScopeOpening & { kind: "group" | "backtick"; words: BodyWords });

const cloneScope = (scope: Scope): Scope =>
	scope.kind === "array"
		? { ...scope }
		: { ...scope, words: scope.words.clone() };

const scopeWords = (scope: Scope): BodyWords | null =>
	scope.kind === "array" ? null : scope.words;

const substitutionStart = ({
	kind,
	openedAt,
	substitution,
}: Scope): number | null => {
	if (openedAt === null || !substitution) return null;
	return kind === "backtick" ? openedAt : openedAt - 1;
};

const buildFloorGroup = (): Scope => ({
	kind: "group",
	words: new BodyWords(),
	openedAt: null,
	substitution: false,
});

/** #6623 */
export class TopScopes {
	root = new BodyWords();
	stack: Scope[] = [];
	closedSubstitutions: ClosedSubstitution[] = [];
	overRead = false;

	/** #6592 */
	static buildOverRead(floor: number): TopScopes {
		const scopes = new TopScopes();
		scopes.stack = Array.from({ length: floor }, buildFloorGroup);
		scopes.overRead = true;
		return scopes;
	}

	clone(): TopScopes {
		return Object.assign(new TopScopes(), {
			root: this.root.clone(),
			stack: this.stack.map(cloneScope),
			closedSubstitutions: this.closedSubstitutions.map((closed) => ({
				...closed,
			})),
			overRead: this.overRead,
		});
	}

	buildCarried(): TopScopes {
		const copy = this.clone();
		copy.stack = copy.stack.map((scope) => ({ ...scope, openedAt: null }));
		copy.closedSubstitutions = [];
		copy.words()?.endWord(true);
		return copy;
	}

	get depth(): number {
		return this.stack.length;
	}

	isInArray(): boolean {
		return this.stack.at(-1)?.kind === "array";
	}

	words(): BodyWords | null {
		const top = this.stack.at(-1);
		return top ? scopeWords(top) : this.root;
	}

	feed(text: string): void {
		const words = this.words();
		if (!words) return;
		for (const [i, line] of text.split("\n").entries()) {
			if (i > 0) words.endWord(true);
			words.feed(line);
		}
	}

	markQuoted(c: string): void {
		this.words()?.markQuoted(c);
	}

	openParen(at: number, before: string): void {
		if (this.words()?.feedOpenParen() === "pattern") return;
		const opening = {
			openedAt: at,
			substitution: SUBSTITUTION_OPENER_END.test(before),
		};
		this.stack.push(
			ARRAY_ASSIGN_END.test(before)
				? { ...opening, kind: "array" }
				: { ...opening, kind: "group", words: new BodyWords() },
		);
	}

	closeParen(at: number) {
		if (this.words()?.feedCloseParen() === "pattern") return ")";
		const closed = this.stack.pop();
		if (!closed) return this.overRead ? ";" : ")";
		this.recordClose(closed, at);
		this.words()?.feedChildClose();
		return ")";
	}

	backtick(at: number): void {
		if (this.overRead) return;
		const open = this.stack.findLastIndex(({ kind }) => kind === "backtick");
		const closed = this.stack[open];
		if (closed) {
			this.stack.length = open;
			this.recordClose(closed, at);
			return;
		}
		this.markQuoted("`");
		this.stack.push({
			kind: "backtick",
			words: new BodyWords(),
			openedAt: at,
			substitution: true,
		});
	}

	recordClose(scope: Scope, at: number): void {
		const start = substitutionStart(scope);
		if (start === null || scope.openedAt === null) return;
		this.closedSubstitutions.push({
			start,
			bodyStart: scope.openedAt + 1,
			end: at,
		});
	}

	openSubstitutionStarts(): number[] {
		return this.stack.flatMap((scope) => substitutionStart(scope) ?? []);
	}

	/** #6592 */
	closersAbove(floor: number): string {
		const { root, stack } = this.buildCarried();
		let closers = "";
		for (let level = stack.length; level >= floor; level--) {
			const scope = level === 0 ? null : stack[level - 1];
			const words = scope ? scopeWords(scope) : root;
			closers += " esac".repeat(words?.cases.length ?? 0);
			if (level > floor) closers += ")";
		}
		return closers;
	}
}
