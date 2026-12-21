// src/lib/changelog.ts
/** Release notes from a changie version file, without its `## vX.Y.Z - date` heading. */
function stripHeading(text) {
	return text.replace(/^##[^\n]*\n/, "").trim();
}
/**
* Adds one `#` to every heading outside code blocks, so notes nest under a
* section title of the same level (changie writes `### Added`).
*/
function demoteHeadings(markdown) {
	let fence = "";
	return markdown.split("\n").map((line) => {
		const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
		if (marker && (!fence || marker.startsWith(fence))) {
			fence = fence ? "" : marker;
			return line;
		}
		return !fence && /^#{1,5} /.test(line) ? `#${line}` : line;
	}).join("\n");
}
export { stripHeading as n, demoteHeadings as t };
