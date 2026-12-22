import type { Fragment, Status } from "./fragment.ts";

/** GitHub rejects comment bodies longer than this. */
export const MAX_COMMENT_LENGTH = 65_536;

const EMOJI: Record<Status, string> = {
  success: ":white_check_mark:",
  failure: ":x:",
  skipped: ":fast_forward:",
  neutral: ":information_source:",
};

const SECTION_START = /^<!-- pr-report:section id=(\S+) sha=(\S*) -->$/;
const SECTION_END = "<!-- /pr-report:section -->";
const STALE_START = "<!-- pr-report:stale -->";
const STALE_END = "<!-- /pr-report:stale -->";

export function commentMarker(key: string): string {
  return `<!-- pr-report:${encodeURIComponent(key)} -->`;
}

export function shortSha(sha: string | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}

/** Cuts markdown to `max` characters, closing an open code fence. */
export function truncateMarkdown(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, Math.max(0, max));
  // Track the open code fence (``` or longer) so the cut doesn't leave it unclosed.
  let open = "";
  for (const line of cut.split("\n")) {
    const fence = line.match(/^\s*(`{3,})(.*)$/);
    if (!fence) continue;
    if (!open) open = fence[1]!;
    else if (fence[1]!.length >= open.length && !fence[2]!.trim()) open = "";
  }
  if (open) cut += `\n${open}`;
  return `${cut}\n\n… truncated ${text.length - max} characters. See the run log for the rest.`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** Markdown for one fragment, without the hidden section markers. */
export function renderSection(fragment: Fragment, maxDetails = Infinity): string {
  const lines = [`### ${EMOJI[fragment.status]} ${fragment.title}`];

  const meta = [fragment.summary, fragment.sha && `\`${shortSha(fragment.sha)}\``];
  if (fragment.runUrl) meta.push(`[View run](${fragment.runUrl})`);
  const metaLine = meta.filter(Boolean).join(" · ");
  if (metaLine) lines.push("", metaLine);

  if (fragment.items?.length) {
    const open = fragment.status === "failure" ? " open" : "";
    const list = fragment.items.map(
      (item) => `- ${EMOJI[item.status]} \`${item.name}\`${item.note ? ` — ${item.note}` : ""}`,
    );
    lines.push(
      "",
      `<details${open}>`,
      `<summary>${fragment.itemsSummary ?? plural(fragment.items.length, "check")}</summary>`,
      "",
      ...list,
      "",
      "</details>",
    );
  }

  if (fragment.details && maxDetails > 0) {
    lines.push(
      "",
      fragment.detailsOpen ? "<details open>" : "<details>",
      "<summary>Details</summary>",
      "",
      truncateMarkdown(fragment.details, maxDetails),
      "",
      "</details>",
    );
  }
  return lines.join("\n");
}

interface Section {
  id: string;
  sha: string;
  /** Rendered markdown, without markers or outdated note. */
  content: string;
}

/** Sections of an existing comment, in order. */
export function parseSections(body: string): Section[] {
  const sections: Section[] = [];
  let current: { id: string; sha: string; lines: string[] } | undefined;
  for (const line of body.split("\n")) {
    const start = line.match(SECTION_START);
    if (start) {
      current = { id: decodeURIComponent(start[1]!), sha: start[2]!, lines: [] };
    } else if (line === SECTION_END && current) {
      sections.push({
        id: current.id,
        sha: current.sha,
        content: stripStale(current.lines.join("\n")),
      });
      current = undefined;
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections;
}

function stripStale(content: string): string {
  const start = content.indexOf(STALE_START);
  const end = content.indexOf(STALE_END);
  if (start === -1 || end === -1) return content;
  return (content.slice(0, start) + content.slice(end + STALE_END.length)).replace(/^\n+/, "");
}

function wrapSection(section: Section, headSha: string | undefined): string {
  const stale =
    headSha && section.sha && section.sha !== headSha
      ? `${STALE_START}\n> [!WARNING]\n> Outdated: from \`${shortSha(section.sha)}\`, not re-run on \`${shortSha(headSha)}\`.\n${STALE_END}\n\n`
      : "";
  return [
    `<!-- pr-report:section id=${encodeURIComponent(section.id)} sha=${section.sha} -->`,
    `${stale}${section.content}`,
    SECTION_END,
  ].join("\n");
}

/** Sections with an `order` come first, lowest first; the rest follow by id. */
function byOrder(a: Fragment, b: Fragment): number {
  const rank = (f: Fragment) => f.order ?? Infinity;
  return rank(a) - rank(b) || a.id.localeCompare(b.id);
}

/** All fragments as plain sections, for the job summary. */
export function renderSummary(fragments: Fragment[]): string {
  return [...fragments]
    .sort(byOrder)
    .map((f) => renderSection(f))
    .join("\n\n");
}

export interface BuildCommentOptions {
  key: string;
  fragments: Fragment[];
  /** Body of the comment being updated; its sections without a new fragment are kept. */
  existingBody?: string;
  /** PR head commit; kept sections from other commits are marked outdated. */
  headSha?: string;
  maxLength?: number;
}

/**
 * Full comment body. Existing sections keep their place and are replaced by a
 * fragment with the same id; new sections are appended in `byOrder` order.
 */
export function buildComment(options: BuildCommentOptions): string {
  const { key, fragments, existingBody, headSha, maxLength = MAX_COMMENT_LENGTH } = options;
  const incoming = new Map([...fragments].sort(byOrder).map((f) => [f.id, f]));
  const kept = existingBody ? parseSections(existingBody) : [];

  const render = (maxDetails: number): string => {
    const toSection = (f: Fragment): Section => ({
      id: f.id,
      sha: f.sha ?? "",
      content: renderSection(f, maxDetails),
    });
    const sections = kept.map((s) => {
      const f = incoming.get(s.id);
      return f ? toSection(f) : s;
    });
    const keptIds = new Set(kept.map((s) => s.id));
    for (const f of incoming.values()) {
      if (!keptIds.has(f.id)) sections.push(toSection(f));
    }
    return [commentMarker(key), ...sections.map((s) => wrapSection(s, headSha))].join("\n\n");
  };

  // Shrink new sections' details until the comment fits.
  const longest = Math.max(0, ...fragments.map((f) => f.details?.length ?? 0));
  let body = render(Infinity);
  let limit = longest;
  while (body.length > maxLength && limit > 0) {
    limit = limit < 128 ? 0 : Math.floor(limit / 2);
    body = render(limit);
  }
  return body.length > maxLength ? truncateMarkdown(body, maxLength - 200) : body;
}
