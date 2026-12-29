import { parseAssignment } from "./assignment-word.mts";
import { BodyWords } from "./shell-body-words.mts";
import { WORD_START_AFTER } from "./shell-words.js";

export const isArrayAssignEnd = (before: string): boolean => {
	if (!before.endsWith("=")) return false;
	for (let start = before.length - 1; start >= 0; start--) {
		if (start > 0 && !WORD_START_AFTER.includes(before.charAt(start - 1)))
			continue;
		const word = before.slice(start);
		if (parseAssignment(word)?.valueStart === word.length) return true;
	}
	return false;
};

const PROCESS_SUBSTITUTION_SIGIL = /[<>]/;
const SIGIL_READ_AS_WORD = "$";

interface SubstitutionSpan {
	start: number;
	bodyStart: number;
}

interface ClosedSubstitution {
	span: SubstitutionSpan | null;
	end: number;
}

interface SubstitutionHead {
	words: string;
	bodies: string;
	start: number;
}

interface BlankedViews {
	words: string;
	bodies: string;
	leadLength: number;
	lineStart: number;
}

interface WrittenWalk {
	out: string;
	restore: (lexed: string) => string;
}

interface ScopeOpening {
	openedAt: number | null;
	substitution: boolean;
	head: SubstitutionHead | null;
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

const substitutionSpan = ({
	kind,
	openedAt,
	substitution,
}: Scope): SubstitutionSpan | null => {
	if (openedAt === null || !substitution) return null;
	return {
		start: kind === "backtick" ? openedAt : openedAt - 1,
		bodyStart: openedAt + 1,
	};
};

const buildFloorGroup = (): Scope => ({
	kind: "group",
	words: new BodyWords(),
	openedAt: null,
	substitution: false,
	head: null,
});

const headOf = (
	scope: Scope,
	{ restore, ...views }: BlankedViews & Pick<WrittenWalk, "restore">,
): SubstitutionHead | null => {
	const span = substitutionSpan(scope);
	if (span === null) return null;
	const { leadLength } = views;
	const upTo = (view: string, end: number) =>
		view.slice(0, leadLength) +
		restore(view.slice(leadLength, leadLength + end));
	return {
		words: upTo(views.words, span.bodyStart),
		bodies: upTo(views.bodies, span.bodyStart),
		start: upTo(views.bodies, span.start).length,
	};
};

/** workflow-core#6623 */
export class TopScopes {
	root = new BodyWords();
	stack: Scope[] = [];
	closedSubstitutions: ClosedSubstitution[] = [];
	carriedHead: (SubstitutionHead & { end: number }) | null = null;
	overRead = false;

	/** workflow-core#6592 */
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
			closedSubstitutions: [...this.closedSubstitutions],
			carriedHead: this.carriedHead,
			overRead: this.overRead,
		});
	}

	buildCarried(walk?: WrittenWalk): TopScopes {
		const copy = this.clone();
		const views = walk
			? { ...this.blankedViews(walk.out), restore: walk.restore }
			: null;
		copy.stack = copy.stack.map((scope) => ({
			...scope,
			openedAt: null,
			head:
				scope.openedAt === null || views === null
					? scope.head
					: headOf(scope, views),
		}));
		copy.closedSubstitutions = [];
		copy.carriedHead = null;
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

	openParen(at: number, before: string, substitution: boolean): void {
		if (this.words()?.feedOpenParen() === "pattern") return;
		const opening = {
			openedAt: at,
			substitution,
			head: null,
		};
		this.stack.push(
			isArrayAssignEnd(before)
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
			head: null,
		});
	}

	recordClose(scope: Scope, at: number): void {
		if (scope.head !== null) this.carriedHead = { ...scope.head, end: at };
		if (scope.substitution)
			this.closedSubstitutions.push({ span: substitutionSpan(scope), end: at });
	}

	blankedViews(prefix: string): BlankedViews {
		const lead = this.carriedHead;
		const leadLength = lead?.bodies.length ?? 0;
		const written = `${lead?.bodies ?? ""}${prefix}`;
		const words = `${lead?.words ?? ""}${prefix}`.split("");
		const bodies = written.split("");
		const closed = this.closedSubstitutions.flatMap(({ span, end }) =>
			span === null || span.start >= prefix.length
				? []
				: [
						{
							start: span.start + leadLength,
							bodyStart: span.bodyStart + leadLength,
							end: end + leadLength,
						},
					],
		);
		if (lead !== null)
			closed.push({
				start: lead.start,
				bodyStart: leadLength,
				end: lead.end + leadLength,
			});
		for (const { start, bodyStart, end } of closed) {
			words.fill("_", start, end + 1);
			bodies.fill("_", bodyStart, end);
			if (PROCESS_SUBSTITUTION_SIGIL.test(written.charAt(start)))
				bodies[start] = SIGIL_READ_AS_WORD;
		}
		return {
			words: words.join(""),
			bodies: bodies.join(""),
			leadLength,
			lineStart: lead === null ? 0 : leadLength + lead.end + 1,
		};
	}

	openSubstitutionCount(): number {
		return this.stack.filter(({ substitution }) => substitution).length;
	}

	isSubstitutionCloseAt(at: number): boolean {
		return this.closedSubstitutions.some(({ end }) => end === at);
	}

	openSubstitutionStarts(): number[] {
		return this.stack.flatMap((scope) => substitutionSpan(scope)?.start ?? []);
	}

	/** workflow-core#6592 */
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
