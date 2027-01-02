export function listDescendants(
	pid: string,
	children: Map<string, string[]>,
	stopPids: Set<string> = new Set(),
): string[] {
	const found: string[] = [];
	const queue = [...(children.get(pid) ?? [])];
	for (let d = queue.shift(); d !== undefined; d = queue.shift()) {
		if (stopPids.has(d)) continue;
		found.push(d);
		queue.push(...(children.get(d) ?? []));
	}
	return found;
}
