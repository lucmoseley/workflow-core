import { guardNameOf } from "./breach-score-rule.js";
import type { Needle } from "./guard-fires.js";
import { readRegisteredGuardSubjects } from "./guard-fires.js";

interface DenyingGuard {
	name: string;
	needles: Needle[];
}

export function readDenyingGuards(root: string): DenyingGuard[] {
	const byName = new Map<string, Needle[]>();
	for (const s of readRegisteredGuardSubjects(root))
		for (const n of s.needles) {
			if (n.kind !== "deny") continue;
			const name = n.core ?? guardNameOf(s.id.slice("guard:".length));
			byName.set(name, [...(byName.get(name) ?? []), n]);
		}
	return [...byName].map(([name, needles]) => ({ name, needles }));
}
