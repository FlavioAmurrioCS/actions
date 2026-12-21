/** Release notes from a changie version file, without its `## vX.Y.Z - date` heading. */
export function stripHeading(text: string): string {
  return text.replace(/^##[^\n]*\n/, "").trim();
}
