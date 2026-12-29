import { NAME } from "./assignment-word.mts";

export const REDIRECT_OPERATOR_KINDS = {
	"&>>": "append",
	"&>": "truncate",
	">>": "append",
	">|": "clobber",
	">&": "descriptor-copy",
	"<<<": "here-string",
	"<<-": "heredoc",
	"<<": "heredoc",
	"<>": "read-write",
	"<&": "descriptor-copy",
	">": "truncate",
	"<": "read",
} as const;

export type RedirectOperator = keyof typeof REDIRECT_OPERATOR_KINDS;
export type OperatorKind = Exclude<
	(typeof REDIRECT_OPERATOR_KINDS)[RedirectOperator],
	"descriptor-copy"
>;

export const REDIRECT_OPERATORS: readonly RedirectOperator[] = (
	Object.keys(REDIRECT_OPERATOR_KINDS) as RedirectOperator[]
).sort((a, b) => b.length - a.length);

export const HEREDOC_OPERATORS: ReadonlySet<string> = new Set(
	REDIRECT_OPERATORS.filter((op) => REDIRECT_OPERATOR_KINDS[op] === "heredoc"),
);

export const REDIRECT_FD = `(?:[0-9]+|\\{${NAME}\\})`;
