export const AT_ONCE = 3; // guess, #8588

export async function checkAll({ versions, starts, check, readSharedOoms }) {
	const [first, ...rest] = versions;
	if (!first) return;
	await check(first, starts[0]);
	const before = readSharedOoms();
	const queue = [...rest];
	await Promise.all(
		starts.map(async (start) => {
			for (let v = queue.shift(); v; v = queue.shift()) await check(v, start);
		}),
	);
	if (readSharedOoms() === before) return;
	for (const v of rest) if (!v.check.pass) await check(v, starts[0]);
}
