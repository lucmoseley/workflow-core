export const braced = (inner: string): string => `$\{${inner}}`;
export const projectScript = (name: string): string =>
	`${braced("CLAUDE_PROJECT_DIR")}/scripts/${name}`;
