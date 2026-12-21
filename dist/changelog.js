// src/lib/changelog.ts
/** Release notes from a changie version file, without its `## vX.Y.Z - date` heading. */
function stripHeading(text) {
	return text.replace(/^##[^\n]*\n/, "").trim();
}
export { stripHeading as t };
