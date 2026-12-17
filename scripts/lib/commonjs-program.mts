export const COMMONJS_PROGRAM =
	/^(?!\.agents\/)(?!(?:.*\/)?fixtures\/)(?:scripts\/|(?:.*\/)?skills\/[^/]+\/scripts\/).*\.[cm]?js$/;

export const buildAddedCommonjsRefusal = (rel: string) =>
	`${rel} is a CommonJS file this range adds. A new program or library is \`.mts\` (§N1); a test kit, fake or fixture module is \`.ts\`.`;
