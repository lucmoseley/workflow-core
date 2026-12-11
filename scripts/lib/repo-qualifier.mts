import { REPO_QUALIFIER } from "./exempt-markers.js";

export const QUALIFIER_AT_END = new RegExp(`(?:${REPO_QUALIFIER})$`, "i");
