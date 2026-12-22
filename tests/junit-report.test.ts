import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const inputs = new Map<string, string>();

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  // Defaults from action.yml: annotate is on, fail-on-failure is off.
  getBooleanInput: vi.fn(
    (name: string) => (inputs.get(name) ?? String(name === "annotate")) === "true",
  ),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
}));

const core = await import("@actions/core");
const {
  buildJUnitFragment,
  formatDuration,
  annotationMessage,
  groupFailures,
  main,
  parseJUnit,
  reportLabel,
  trimSharedPrefix,
} = await import("../src/actions/junit-report.ts");

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/junit/${name}`, import.meta.url), "utf8");
const summarize = (name: string) =>
  parseJUnit(fixture(name)).cases.map((c) => `${c.status}${c.flaky ? " (flaky)" : ""} ${c.name}`);

describe("parseJUnit", () => {
  it("reads pytest, with the failing line from the traceback", () => {
    const report = parseJUnit(fixture("pytest.xml"));
    // Failures get pytest's node id from their location; the others have no file to go on.
    expect(summarize("pytest.xml")).toEqual([
      "success tests.test_api::test_login",
      "failure tests/test_api.py::test_logout",
      "failure tests/test_api.py::test_query",
      "skipped tests.test_api::test_fetch",
      "success tests.test_api.TestUser::test_name",
    ]);
    const logout = report.cases[1]!;
    expect(logout).toMatchObject({ file: "tests/test_api.py", line: 8, output: "session closed" });
    expect(logout.message).toMatch(/^AssertionError: logout should succeed/);
    expect(report.cases[2]).toMatchObject({ file: "tests/test_api.py", line: 12 });
    expect(report.cases[3]!.message).toBe("needs network");
    expect(report.time).toBeCloseTo(0.012);
  });

  it("names every test by its node id in pytest's xunit1 format, which has the file", () => {
    expect(summarize("pytest-xunit1.xml")).toEqual([
      "success tests/test_api.py::test_login",
      "failure tests/test_api.py::test_logout",
      "failure tests/test_api.py::test_query",
      "skipped tests/test_api.py::test_fetch",
      "success tests/test_api.py::TestUser::test_name",
    ]);
  });

  it("reads Vitest, which uses the file as the class name", () => {
    const report = parseJUnit(fixture("vitest.xml"));
    expect(summarize("vitest.xml")).toEqual([
      "success tests/math.test.ts::math > adds",
      "failure tests/math.test.ts::math > divides",
      "skipped tests/math.test.ts::math > rounds",
      "failure tests/math.test.ts::math > throws",
    ]);
    expect(report.cases[1]).toMatchObject({
      file: "tests/math.test.ts",
      line: 9,
      output: "dividing",
    });
  });

  it("reads Jest, which has no failure message", () => {
    expect(summarize("jest.xml")).toEqual([
      "success math adds",
      "failure math divides",
      "skipped math rounds",
    ]);
    expect(parseJUnit(fixture("jest.xml")).cases[1]!.message).toBe(
      "Error: expect(received).toBe(expected) // Object.is equality",
    );
  });

  it("reads Go reports from gotestsum", () => {
    expect(summarize("go.xml")).toEqual([
      "success example.com/app/math::TestAdd",
      "failure example.com/app/math::TestDivide",
      "skipped example.com/app/math::TestFetch",
    ]);
    expect(parseJUnit(fixture("go.xml")).cases[1]!.text).toContain(
      "math_test.go:12: Divide(10, 4)",
    );
  });

  it("reads a Surefire report: errors fail, flaky tests pass", () => {
    expect(summarize("surefire.xml")).toEqual([
      "success com.example.MathTest::adds",
      "failure com.example.MathTest::divides",
      "failure com.example.MathTest::reads",
      "skipped com.example.MathTest::rounds",
      "success (flaky) com.example.MathTest::retries",
    ]);
    const divides = parseJUnit(fixture("surefire.xml")).cases[1]!;
    expect(divides.message).toBe("expected: <2> but was: <3>");
    expect(divides.output).toBe("dividing 10 by 4");
  });

  it("counts test cases, not the suite's totals, and reads nested suites", () => {
    const xml = `<testsuites><testsuite name="outer" tests="99" failures="0">
      <testsuite name="inner"><testcase name="a"/><testcase name="b"><error/></testcase></testsuite>
    </testsuite></testsuites>`;
    expect(parseJUnit(xml).cases.map((c) => c.status)).toEqual(["success", "failure"]);
  });

  it("uses pytest's 0-based line attribute when the traceback has no location", () => {
    const xml = `<testsuite name="pytest"><testcase classname="t" name="x" file="t.py" line="4">
      <failure message="boom">boom</failure></testcase></testsuite>`;
    expect(parseJUnit(xml).cases[0]).toMatchObject({ file: "t.py", line: 5 });
  });

  it("rejects XML that isn't a JUnit report", () => {
    expect(() => parseJUnit("<coverage/>")).toThrow(/no <testsuites> or <testsuite>/);
  });
});

describe("formatDuration", () => {
  it("picks a unit by size", () => {
    expect(formatDuration(0.0042)).toBe("4ms");
    expect(formatDuration(14.23)).toBe("14.2s");
    expect(formatDuration(125)).toBe("2m 5s");
  });
});

describe("buildJUnitFragment", () => {
  const options = { id: "tests", title: "Tests", maxFailures: 20 };

  it("summarizes all reports and lists the failures", () => {
    const fragment = buildJUnitFragment(
      [parseJUnit(fixture("pytest.xml")), parseJUnit(fixture("surefire.xml"))],
      options,
    );
    expect(fragment.status).toBe("failure");
    expect(fragment.summary).toBe("4 passed · 4 failed · 2 skipped · 1 flaky · 63ms");
    expect(fragment.items?.map((i) => i.name)).toEqual([
      "tests/test_api.py::test_logout",
      "tests/test_api.py::test_query",
      "com.example.MathTest::divides",
      "com.example.MathTest::reads",
    ]);
    expect(fragment.items?.[2]?.note).toBe("expected: <2> but was: <3>");
    expect(fragment.itemsSummary).toBe("4 failed tests");
    expect(fragment.details).toContain(
      "#### `tests/test_api.py::test_logout` (`tests/test_api.py:8`)",
    );
    expect(fragment.details).toContain("Output:\n\n```text\nsession closed\n```");
  });

  it("caps items and details at max-failures, but counts every failure", () => {
    const fragment = buildJUnitFragment([parseJUnit(fixture("surefire.xml"))], {
      ...options,
      maxFailures: 1,
    });
    expect(fragment.summary).toMatch(/^2 passed · 2 failed/);
    expect(fragment.items).toHaveLength(1);
    expect(fragment.itemsSummary).toBe("1 failed test");
    expect(fragment.details).toContain("…and 1 more failed tests.");
  });

  it("passes when nothing failed, and is skipped when every test was", () => {
    const passing = parseJUnit('<testsuite><testcase name="a"/></testsuite>');
    const skipped = parseJUnit('<testsuite><testcase name="a"><skipped/></testcase></testsuite>');
    expect(buildJUnitFragment([passing], options)).toMatchObject({ status: "success" });
    expect(buildJUnitFragment([skipped], options)).toMatchObject({ status: "skipped" });
    expect(buildJUnitFragment([parseJUnit("<testsuites/>")], options).status).toBe("neutral");
  });
});

describe("matrix labels", () => {
  it("fills {dir} and {file} from the report's path", () => {
    expect(reportLabel("{dir}", "junit/junit-3.12/junit.xml")).toBe("junit-3.12");
    expect(reportLabel("py{file}", "reports/3.13.xml")).toBe("py3.13");
    expect(() => reportLabel("{job}", "junit.xml")).toThrow(/Unknown placeholder \{job\}/);
  });

  it("drops the start every label shares, up to a separator", () => {
    expect(trimSharedPrefix(["junit-3.11", "junit-3.12"])).toEqual(["3.11", "3.12"]);
    expect(trimSharedPrefix(["tests_ubuntu_py3.12", "tests_macos_py3.12"])).toEqual([
      "ubuntu_py3.12",
      "macos_py3.12",
    ]);
    // Without a separator, or when a label would be empty, the labels stay.
    expect(trimSharedPrefix(["py3.11", "py3.12"])).toEqual(["py3.11", "py3.12"]);
    expect(trimSharedPrefix(["junit-", "junit-3.12"])).toEqual(["junit-", "junit-3.12"]);
    expect(trimSharedPrefix(["junit-3.12"])).toEqual(["junit-3.12"]);
  });

  const labeled = (label: string, xml = fixture("pytest.xml")) => ({ ...parseJUnit(xml), label });
  // 3.13's logout fails with another message.
  const other = fixture("pytest.xml").replace(
    "AssertionError: logout should succeed",
    "AssertionError: logout timed out",
  );

  it("merges a test's failures across jobs, with a variant per message", () => {
    const groups = groupFailures([labeled("3.11"), labeled("3.12"), labeled("3.13", other)]);
    expect(groups.map((g) => [g.test.name, g.labels])).toEqual([
      ["tests/test_api.py::test_logout", ["3.11", "3.12", "3.13"]],
      ["tests/test_api.py::test_query", ["3.11", "3.12", "3.13"]],
    ]);
    expect(groups[0]!.variants.map((v) => [v.test.message?.split("\n")[0], v.labels])).toEqual([
      ["AssertionError: logout should succeed", ["3.11", "3.12"]],
      ["AssertionError: logout timed out", ["3.13"]],
    ]);
    expect(annotationMessage(groups[0]!)).toBe(
      "[3.11, 3.12] AssertionError: logout should succeed\n[3.13] AssertionError: logout timed out",
    );
    expect(annotationMessage(groups[1]!)).toMatch(/^\[3\.11, 3\.12, 3\.13\] failed on setup/);
    // Without labels, every failure stays its own.
    expect(
      groupFailures([parseJUnit(fixture("pytest.xml")), parseJUnit(fixture("pytest.xml"))]),
    ).toHaveLength(4);
  });

  it("gives each failed test one item, and each message its jobs in the details", () => {
    const fragment = buildJUnitFragment(
      [labeled("3.11"), labeled("3.12"), labeled("3.13", other)],
      { id: "tests", title: "Tests", maxFailures: 20 },
    );
    expect(fragment.summary).toMatch(/^6 passed · 6 failed · 3 skipped/);
    expect(fragment.itemsSummary).toBe("2 failed tests");
    expect(fragment.items).toEqual([
      {
        name: "tests/test_api.py::test_logout [3.11, 3.12, 3.13]",
        status: "failure",
        note: "2 different messages, such as: AssertionError: logout should succeed",
      },
      expect.objectContaining({ name: "tests/test_api.py::test_query [3.11, 3.12, 3.13]" }),
    ]);
    expect(fragment.details).toContain("| 3.13 | 2 | 2 | 1 |");
    expect(fragment.details).toContain(
      "#### `tests/test_api.py::test_logout` (`tests/test_api.py:8`) [3.11, 3.12, 3.13]\n\n3.11, 3.12:\n",
    );
    expect(fragment.details).toContain("\n3.13:\n");
  });
});

describe("main", () => {
  let dir: string;
  let fragments: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    inputs.clear();
    dir = await mkdtemp(join(tmpdir(), "junit-"));
    fragments = join(dir, "fragments");
    inputs.set("fragment-dir", fragments);
  });

  const writtenFragment = () =>
    JSON.parse(readFileSync(join(fragments, "tests.json"), "utf8")) as {
      status: string;
      summary: string;
    };

  it("reads every matching report, annotates failures and doesn't fail by default", async () => {
    await writeFile(join(dir, "junit-py.xml"), fixture("pytest.xml"));
    await writeFile(join(dir, "junit-js.xml"), fixture("vitest.xml"));
    inputs.set("files", `${dir}/junit-*.xml`);
    await main();
    expect(writtenFragment()).toMatchObject({ status: "failure" });
    expect(writtenFragment().summary).toMatch(/^3 passed · 4 failed · 2 skipped/);
    expect(core.error).toHaveBeenCalledWith(expect.stringMatching(/^AssertionError/), {
      title: "tests/test_api.py::test_logout",
      file: "tests/test_api.py",
      startLine: 8,
    });
    expect(core.setOutput).toHaveBeenCalledWith("failed", "4");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("doesn't annotate when annotate is off, and still reports the failures", async () => {
    await writeFile(join(dir, "junit.xml"), fixture("pytest.xml"));
    inputs.set("files", `${dir}/junit.xml`);
    inputs.set("annotate", "false");
    await main();
    expect(core.error).not.toHaveBeenCalled();
    expect(writtenFragment()).toMatchObject({ status: "failure" });
    expect(core.setOutput).toHaveBeenCalledWith("failed", "2");
  });

  // Failed tests in t.py, the first `withoutFile` of them without a location.
  const failures = (count: number, withoutFile = 0) =>
    `<testsuite name="t" tests="${count}" failures="${count}">${Array.from(
      { length: count },
      (_, i) =>
        `<testcase classname="t" name="test_${i + 1}"${
          i < withoutFile ? "" : ` file="t.py" line="${i + 1}"`
        }><failure message="boom ${i + 1}"/></testcase>`,
    ).join("")}</testsuite>`;

  it("stays within GitHub's 10 errors per step, and the last counts the failures left out", async () => {
    await writeFile(join(dir, "junit.xml"), failures(15, 2));
    inputs.set("files", `${dir}/junit.xml`);
    inputs.set("max-failures", "5");
    await main();
    expect(core.error).toHaveBeenCalledTimes(10);
    expect(core.error).toHaveBeenNthCalledWith(9, "boom 11", {
      title: "t.py::test_11",
      file: "t.py",
      startLine: 11,
    });
    // 15 failures: 10 annotated, 2 without a file and 3 past the limit.
    expect(core.error).toHaveBeenLastCalledWith(
      "boom 12. 5 more failed tests without annotations. The tests section has the details.",
      { title: "t.py::test_12", file: "t.py", startLine: 12 },
    );
    // max-failures limits the section's items, not the annotations.
    expect(
      (JSON.parse(readFileSync(join(fragments, "tests.json"), "utf8")) as { items: unknown[] })
        .items,
    ).toHaveLength(5);
  });

  it("annotates up to 10 failures without a count", async () => {
    await writeFile(join(dir, "junit.xml"), failures(10));
    inputs.set("files", `${dir}/junit.xml`);
    await main();
    expect(core.error).toHaveBeenCalledTimes(10);
    expect(core.error).toHaveBeenLastCalledWith("boom 10", expect.anything());
  });

  it("combines a matrix's reports by folder, with an annotation per merged failure", async () => {
    for (const version of ["3.11", "3.12"]) {
      await mkdir(join(dir, "junit", `junit-${version}`), { recursive: true });
      await writeFile(join(dir, "junit", `junit-${version}`, "junit.xml"), fixture("pytest.xml"));
    }
    inputs.set("files", `${dir}/junit/*/junit.xml`);
    inputs.set("label", "{dir}");
    await main();
    expect(writtenFragment().summary).toMatch(/^4 passed · 4 failed · 2 skipped/);
    // Two failed tests, each failing in both jobs: an annotation each, not four.
    expect(core.error).toHaveBeenCalledTimes(2);
    expect(core.error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[3\.11, 3\.12\] AssertionError: logout should succeed/),
      { title: "tests/test_api.py::test_logout", file: "tests/test_api.py", startLine: 8 },
    );
    expect(core.setOutput).toHaveBeenCalledWith("failed", "4");
  });

  it("fails on failed tests when asked", async () => {
    await writeFile(join(dir, "junit.xml"), fixture("go.xml"));
    inputs.set("files", `${dir}/junit.xml`);
    inputs.set("fail-on-failure", "true");
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringMatching(/^1 test\(s\) failed/));
  });

  it("fails on a report it can't read, and still reports the rest", async () => {
    await writeFile(join(dir, "a.xml"), fixture("jest.xml"));
    await writeFile(join(dir, "b.xml"), "<coverage/>");
    inputs.set("files", `${dir}/*.xml`);
    await main();
    expect(writtenFragment().summary).toMatch(/^1 passed · 1 failed/);
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("b.xml"));
  });

  it("warns without reports by default, and can fail or stay quiet instead", async () => {
    inputs.set("files", `${dir}/missing/*.xml`);
    await main();
    expect(writtenFragment()).toMatchObject({
      status: "neutral",
      summary: "No test reports found",
    });
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining("No test reports match"));

    inputs.set("if-no-files", "error");
    await main();
    expect(writtenFragment().status).toBe("failure");
    expect(core.setFailed).toHaveBeenCalled();

    vi.clearAllMocks();
    inputs.set("if-no-files", "ignore");
    inputs.set("fragment-dir", join(dir, "quiet"));
    await main();
    expect(core.setOutput).toHaveBeenCalledWith("result", "neutral");
    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.warning).not.toHaveBeenCalled();
  });

  it("rejects bad inputs", async () => {
    await expect(main()).rejects.toThrow(/files is required/);
    inputs.set("files", "*.xml");
    inputs.set("if-no-files", "maybe");
    await expect(main()).rejects.toThrow(/Unknown if-no-files/);
  });
});
