export function parseHookArgv(command: string, args: unknown): string[] | null {
	if (typeof args === "string") return args ? [command, args] : [command];
	return Array.isArray(args) ? [command, ...args.map(String)] : null;
}
