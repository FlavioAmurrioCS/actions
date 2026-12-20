import { o as setOutput, r as info, t as getInput } from "./core.js";
// src/actions/hello.ts
function main() {
	const greeting = `Hello, ${getInput("who-to-greet") || "World"}!`;
	info(greeting);
	setOutput("greeting", greeting);
	setOutput("time", (/* @__PURE__ */ new Date()).toISOString());
}
export { main };
