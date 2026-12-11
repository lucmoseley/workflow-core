import { requiredGroup } from "./regex-group.mts";

const OWNER_NAME = /^implement-(\d+)(?:-|$)/;

export function ownerTicketOf(name: string): number | null {
	const named = OWNER_NAME.exec(name);
	return named === null ? null : Number(requiredGroup(named, 1, OWNER_NAME));
}
