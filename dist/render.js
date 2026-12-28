// src/lib/render.ts
/** GitHub rejects comment bodies longer than this. */
const MAX_COMMENT_LENGTH = 65536;
const EMOJI = {
	success: ":white_check_mark:",
	failure: ":x:",
	skipped: ":fast_forward:",
	neutral: ":information_source:"
};
const SECTION_START = /^<!-- pr-report:section id=(\S+) sha=(\S*) -->$/;
const SECTION_END = "<!-- /pr-report:section -->";
const RUN_START = /^<!-- pr-report:run workflow=(\S+) id=(\d+) attempt=(\d+) state=(pending|cancelled|empty|complete) -->$/;
const RUN_END = "<!-- /pr-report:run -->";
const STALE_START = "<!-- pr-report:stale -->";
const STALE_END = "<!-- /pr-report:stale -->";
function commentMarker(key) {
	return `<!-- pr-report:${encodeURIComponent(key)} -->`;
}
function shortSha(sha) {
	return sha ? sha.slice(0, 7) : "";
}
/** Cuts markdown to `max` characters, closing an open code fence. */
function truncateMarkdown(text, max) {
	if (text.length <= max) return text;
	let cut = text.slice(0, Math.max(0, max));
	let open = "";
	for (const line of cut.split("\n")) {
		const fence = line.match(/^\s*(`{3,})(.*)$/);
		if (!fence) continue;
		if (!open) open = fence[1];
		else if (fence[1].length >= open.length && !fence[2].trim()) open = "";
	}
	if (open) cut += `\n${open}`;
	return `${cut}\n\n… truncated ${text.length - max} characters. See the run log for the rest.`;
}
function plural(count, word) {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}
/** Markdown for one fragment, without the hidden section markers. */
function renderSection(fragment, maxDetails = 1e400) {
	const lines = [`### ${EMOJI[fragment.status]} ${fragment.title}`];
	const meta = [fragment.summary, fragment.sha && `\`${shortSha(fragment.sha)}\``];
	if (fragment.runUrl) meta.push(`[View run](${fragment.runUrl})`);
	const metaLine = meta.filter(Boolean).join(" · ");
	if (metaLine) lines.push("", metaLine);
	if (fragment.items?.length) {
		const open = fragment.status === "failure" ? " open" : "";
		const list = fragment.items.map((item) => `- ${EMOJI[item.status]} \`${item.name}\`${item.note ? ` — ${item.note}` : ""}`);
		lines.push("", `<details${open}>`, `<summary>${fragment.itemsSummary ?? plural(fragment.items.length, "check")}</summary>`, "", ...list, "", "</details>");
	}
	if (fragment.details && maxDetails > 0) lines.push("", fragment.detailsOpen ? "<details open>" : "<details>", "<summary>Details</summary>", "", truncateMarkdown(fragment.details, maxDetails), "", "</details>");
	return lines.join("\n");
}
/** Sections of an existing comment, in order. */
function parseSections(body) {
	const sections = [];
	let current;
	for (const line of body.split("\n")) {
		const start = line.match(SECTION_START);
		if (start) current = {
			id: decodeURIComponent(start[1]),
			sha: start[2],
			lines: []
		};
		else if (line === SECTION_END && current) {
			sections.push({
				id: current.id,
				sha: current.sha,
				content: stripStale(current.lines.join("\n"))
			});
			current = void 0;
		} else if (current) current.lines.push(line);
	}
	return sections;
}
function stripStale(content) {
	const start = content.indexOf(STALE_START);
	const end = content.indexOf(STALE_END);
	if (start === -1 || end === -1) return content;
	return (content.slice(0, start) + content.slice(end + 25)).replace(/^\n+/, "");
}
function wrapSection(section, headSha) {
	const stale = headSha && section.sha && section.sha !== headSha ? `${STALE_START}\n> [!WARNING]\n> Outdated: from \`${shortSha(section.sha)}\`, not re-run on \`${shortSha(headSha)}\`.\n${STALE_END}\n\n` : "";
	return [
		`<!-- pr-report:section id=${encodeURIComponent(section.id)} sha=${section.sha} -->`,
		`${stale}${section.content}`,
		SECTION_END
	].join("\n");
}
/** Negative when `a` is older than `b`, zero for the same attempt of the same run. */
function compareRuns(a, b) {
	return a.id - b.id || a.attempt - b.attempt;
}
/**
* The last run of each workflow that wrote to the comment. Comments from v1.7.0 and older have
* none. Records come before the sections, so a report's own text is never read as one.
*/
function parseRuns(body) {
	const runs = [];
	let current;
	for (const line of body.split("\n")) {
		if (SECTION_START.test(line)) break;
		const start = line.match(RUN_START);
		if (start) {
			const [, workflow, id, attempt, state] = start;
			current = {
				run: {
					workflow: decodeURIComponent(workflow),
					id: Number(id),
					attempt: Number(attempt),
					state
				},
				lines: []
			};
		} else if (line === RUN_END && current) {
			runs.push({
				...current.run,
				notice: current.lines.join("\n")
			});
			current = void 0;
		} else if (current) current.lines.push(line);
	}
	return runs;
}
function wrapRun(run) {
	return [
		`<!-- pr-report:run workflow=${encodeURIComponent(run.workflow)} id=${run.id} attempt=${run.attempt} state=${run.state} -->`,
		...run.notice ? [run.notice] : [],
		RUN_END
	].join("\n");
}
const NOTICE_TITLE = {
	pending: ":hourglass_flowing_sand: **Checks are running**",
	cancelled: ":no_entry_sign: **Checks were cancelled**",
	empty: ":information_source: **Nothing to report**"
};
/** The quote above the sections that says how the run is going. */
function renderNotice(state, kept, headSha, runUrl) {
	if (state === "complete") return "";
	const title = NOTICE_TITLE[state] + (headSha ? ` for \`${shortSha(headSha)}\`` : "");
	const lines = [runUrl ? `${title} · [View run](${runUrl})` : title];
	if (kept.length) {
		const shas = new Set(kept.map((s) => s.sha));
		const [sha] = shas;
		let from = "earlier runs";
		if (shas.size === 1) from = sha && sha !== headSha ? `\`${shortSha(sha)}\`` : "an earlier run";
		const replaced = state === "pending" ? " and will be replaced" : "";
		lines.push(`The results below are from ${from}${replaced}.`);
	} else if (state === "pending") lines.push("The report will appear here when they finish.");
	return lines.map((line) => `> ${line}`).join("\n");
}
/** Sections with an `order` come first, lowest first; the rest follow by id. */
function byOrder(a, b) {
	const rank = (f) => f.order ?? 1e400;
	return rank(a) - rank(b) || a.id.localeCompare(b.id);
}
/** All fragments as plain sections, for the job summary. */
function renderSummary(fragments) {
	return [...fragments].sort(byOrder).map((f) => renderSection(f)).join("\n\n");
}
/**
* Full comment body. Existing sections keep their place and are replaced by a
* fragment with the same id; new sections are appended in `byOrder` order.
* Records of other workflows' runs are kept too.
*/
function buildComment(options) {
	const { key, fragments, existingBody, headSha, run, maxLength = MAX_COMMENT_LENGTH } = options;
	const incoming = new Map([...fragments].sort(byOrder).map((f) => [f.id, f]));
	const kept = existingBody ? parseSections(existingBody) : [];
	const runs = new Map((existingBody ? parseRuns(existingBody) : []).map((r) => [r.workflow, r]));
	if (run) {
		const notice = renderNotice(run.state, kept, headSha, options.runUrl);
		runs.set(run.workflow, {
			...run,
			notice
		});
	}
	const render = (maxDetails) => {
		const toSection = (f) => ({
			id: f.id,
			sha: f.sha ?? "",
			content: renderSection(f, maxDetails)
		});
		const sections = kept.map((s) => {
			const f = incoming.get(s.id);
			return f ? toSection(f) : s;
		});
		const keptIds = new Set(kept.map((s) => s.id));
		for (const f of incoming.values()) if (!keptIds.has(f.id)) sections.push(toSection(f));
		return [
			commentMarker(key),
			...[...runs.values()].map(wrapRun),
			...sections.map((s) => wrapSection(s, headSha))
		].join("\n\n");
	};
	const longest = Math.max(0, ...fragments.map((f) => f.details?.length ?? 0));
	let body = render(1e400);
	let limit = longest;
	while (body.length > maxLength && limit > 0) {
		limit = limit < 128 ? 0 : Math.floor(limit / 2);
		body = render(limit);
	}
	return body.length > maxLength ? truncateMarkdown(body, maxLength - 200) : body;
}
export { plural as a, shortSha as c, parseRuns as i, commentMarker as n, renderSection as o, compareRuns as r, renderSummary as s, buildComment as t };
