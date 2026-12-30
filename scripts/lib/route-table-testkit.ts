export const buildRouteTable = (routes: Record<string, string>) =>
	[
		"## Route rows",
		"",
		"| Path | Code kind |",
		"|---|---|",
		...Object.entries(routes).map(
			([glob, kind]) => `| \`${glob}\` | ${kind} |`,
		),
		"",
	].join("\n");
