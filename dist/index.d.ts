export type Phase = "pre" | "main" | "post";
export type ActionModule = Partial<Record<Phase, () => Promise<void> | void>>;
export declare const actionNames: string[];
/**
 * Entry point used by every `<action>/<phase>.js` shim, and public in the npm
 * package as `@flavioamurriocs/actions/run`. Reads the inputs from the
 * environment, and fails the step instead of throwing.
 */
export declare function run(name: string, phase?: Phase): Promise<void>;