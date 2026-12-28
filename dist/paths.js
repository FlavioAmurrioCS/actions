import { isAbsolute, normalize } from "node:path";
// src/lib/paths.ts
/** A path relative to `root`, refusing ones that leave it or touch a .git folder. */
function safePath(path, root = "repository") {
	const clean = normalize(path).replace(/[\\/]+$/, "");
	const parts = clean.split(/[\\/]/);
	if (!clean || clean === "." || isAbsolute(path) || parts.includes("..")) throw new Error(`paths must stay inside the ${root}, got "${path}"`);
	if (parts.some((part) => part.toLowerCase() === ".git")) throw new Error(`paths can't be in .git, got "${path}"`);
	return clean;
}
export { safePath as t };
