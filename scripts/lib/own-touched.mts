import { readLaunchRoot } from "./launch-snapshot.mts";
import { buildUnattributedNote, ownDefaultWork } from "./own-selection.js";
import idSeam from "./session-id.js";
import { readTouchedBase, selectTouched } from "./touched-tests.js";

export function selectOwnTouched(
	root: string,
	options: { suite: "vitest" | "pytest"; unbounded?: boolean },
) {
	const sessionId = idSeam.fromEnv();
	const from = readTouchedBase();
	const ownWork =
		sessionId && from === "merge-base"
			? ownDefaultWork(root, sessionId, { writtenIn: readLaunchRoot(root) })
			: undefined;
	if (ownWork === null)
		throw new Error(
			"this session's own work could not be read: git would not say what is uncommitted, write the commit carrying it, or diff that commit",
		);
	return {
		from,
		note: buildUnattributedNote(ownWork?.unattributed ?? []),
		...selectTouched(root, {
			...options,
			from,
			...(ownWork ? { ownWork } : {}),
		}),
	};
}
