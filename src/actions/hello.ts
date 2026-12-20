import * as core from "@actions/core";

export function main(): void {
  const name = core.getInput("who-to-greet") || "World";
  const greeting = `Hello, ${name}!`;
  core.info(greeting);
  core.setOutput("greeting", greeting);
  core.setOutput("time", new Date().toISOString());
}
