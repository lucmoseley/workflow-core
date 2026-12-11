import { dollarBrace } from "./sh-quote.mts";

export const projectScript = (name: string): string =>
	`${dollarBrace("CLAUDE_PROJECT_DIR")}/scripts/${name}`;
