import { braced } from "./shell-braced.mts";

export const projectScript = (name: string): string =>
	`${braced("CLAUDE_PROJECT_DIR")}/scripts/${name}`;
