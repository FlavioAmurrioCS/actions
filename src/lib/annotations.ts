import * as core from "@actions/core";

/** GitHub keeps this many error annotations, and as many warnings, per step. It drops the rest. */
export const MAX_ANNOTATIONS = 10;

export interface Annotation {
  message: string;
  properties: core.AnnotationProperties;
}

/**
 * Adds the annotations, up to GitHub's limit per step. Past the limit, the
 * last annotation also says how many it left out. It stays on its own lines,
 * so all of them show in the PR's diff. `total` counts what the annotations
 * stand for, when some of it can't be annotated.
 */
export function addAnnotations(
  level: "error" | "warning",
  annotations: Annotation[],
  leftOut: (count: number) => string,
  total = annotations.length,
): void {
  // Named functions, not core[level], so the bundle leaves out the rest of @actions/core.
  const log = level === "error" ? core.error : core.warning;
  const shown = annotations.slice(0, MAX_ANNOTATIONS);
  const left = annotations.length > MAX_ANNOTATIONS ? total - shown.length : 0;
  shown.forEach(({ message, properties }, i) => {
    // Failure messages often end without a period: add one before the count.
    const end = /[.!?]$/.test(message) ? " " : ". ";
    const more = left && i === shown.length - 1 ? `${end}${leftOut(left)}` : "";
    log(message + more, properties);
  });
}
