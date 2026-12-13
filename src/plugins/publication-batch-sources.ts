import { dateFromParts, doiUrl, landingPage, normalizeDoi, plainText } from "./publication-metadata";
import type { Citation } from "./publication-metadata";

type ProviderFetch = (url: string, options: RequestInit) => Promise<Response>;

const months: Record<string, number> = {
	jan: 1, january: 1,
	feb: 2, february: 2,
	mar: 3, march: 3,
	apr: 4, april: 4,
	may: 5,
	jun: 6, june: 6,
	jul: 7, july: 7,
	aug: 8, august: 8,
	sep: 9, sept: 9, september: 9,
	oct: 10, october: 10,
	nov: 11, november: 11,
	dec: 12, december: 12,
};

function parseMonth(value: string | undefined): number | undefined {
	if (!value) return;
	const clean = value.trim().toLowerCase();
	if (clean in months) return months[clean];
	const num = Number(clean);
	if (Number.isInteger(num) && num >= 1 && num <= 12) return num;
}

function stripTrailingPeriod(title: string): string {
	return title.length > 3 && title.endsWith(".") && !/\b(?:[A-Za-z]\.){2,}$/.test(title)
		? title.slice(0, -1).trimEnd()
		: title;
}

// --- PubMed import ---

export function parsePubmedIds(value: unknown): string[] {
	if (typeof value !== "string") return [];
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const token of value.split(/[\s,;]+/).filter(Boolean)) {
		let id = token.replace(/^pmid:\s*/i, "");
		if (/^https?:\/\//i.test(id)) {
			try {
				const url = new URL(id);
				if (!/^(?:pubmed\.ncbi\.nlm\.nih\.gov|www\.ncbi\.nlm\.nih\.gov)$/i.test(url.hostname)) continue;
				const match = url.pathname.match(/\/(?:pubmed\/)?(\d{1,12})\/?$/);
				if (!match) continue;
				id = match[1];
			} catch {
				continue;
			}
		}
		if (!/^\d{1,12}$/.test(id) || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

function tagContent(xml: string, tag: string): string | undefined {
	const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
	return match?.[1];
}

function allTags(xml: string, tag: string): string[] {
	return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => m[1]);
}

function pubmedAuthors(articleXml: string): string | undefined {
	const listXml = tagContent(articleXml, "AuthorList");
	if (!listXml) return;
	const formatted: string[] = [];
	for (const authorXml of allTags(listXml, "Author")) {
		const collective = plainText(tagContent(authorXml, "CollectiveName"));
		if (collective) {
			formatted.push(collective);
			continue;
		}
		const fore = plainText(tagContent(authorXml, "ForeName"));
		const last = plainText(tagContent(authorXml, "LastName"));
		const full = [fore, last].filter(Boolean).join(" ") || plainText(tagContent(authorXml, "Initials"));
		if (full) formatted.push(full);
	}
	return formatted.join(", ") || undefined;
}

function pubmedDate(articleXml: string, pubmedDataXml: string) {
	const candidates = [
		...allTags(articleXml, "ArticleDate"),
		tagContent(articleXml, "PubDate") ?? "",
		...allTags(pubmedDataXml, "PubMedPubDate"),
	];
	for (const block of candidates) {
		const year = plainText(tagContent(block, "Year"));
		if (!year) {
			const medline = plainText(tagContent(block, "MedlineDate"))?.match(/\b(\d{4})\b/);
			if (medline) return dateFromParts([medline[1]]);
			continue;
		}
		const month = parseMonth(plainText(tagContent(block, "Month")));
		const day = plainText(tagContent(block, "Day"));
		const parsed = dateFromParts([year, month, day]);
		if (parsed.publication_date) return parsed;
	}
	for (const block of candidates) {
		const year = plainText(tagContent(block, "Year"));
		if (year) return dateFromParts([year]);
	}
	return {};
}

function pubmedAbstract(articleXml: string): string | undefined {
	const abstractXml = tagContent(articleXml, "Abstract");
	if (!abstractXml) return;
	const parts: string[] = [];
	for (const match of abstractXml.matchAll(/<AbstractText(?:\s[^>]*)?>([\s\S]*?)<\/AbstractText>/gi)) {
		const labelMatch = match[0].match(/\bLabel="([^"]+)"/i);
		const body = plainText(match[1]);
		if (!body) continue;
		parts.push(labelMatch?.[1] && !/^(?:unlabelled|abstract)$/i.test(labelMatch[1])
			? `${labelMatch[1]}: ${body}` : body);
	}
	return parts.join(" ") || undefined;
}

function pubmedDoi(articleXml: string, pubmedDataXml: string): string | undefined {
	for (const source of [pubmedDataXml, articleXml]) {
		for (const match of source.matchAll(/<(?:ArticleId|ELocationID)\b[^>]*?(?:IdType|EIdType)="doi"[^>]*>([\s\S]*?)<\/(?:ArticleId|ELocationID)>/gi)) {
			const doi = normalizeDoi(plainText(match[1]));
			if (doi) return doi;
		}
	}
}

export function parsePubmedXml(xml: string, requestedIds: string[] = []) {
	const articles = allTags(xml, "PubmedArticle");
	const citations: Citation[] = [];
	const foundIds = new Set<string>();
	let skipped = 0;

	for (const entryXml of articles) {
		const citationXml = tagContent(entryXml, "MedlineCitation") ?? entryXml;
		const articleXml = tagContent(citationXml, "Article") ?? "";
		const pubmedDataXml = tagContent(entryXml, "PubmedData") ?? "";
		const pmid = plainText(tagContent(citationXml, "PMID"));
		if (pmid) foundIds.add(pmid);

		const rawTitle = plainText(tagContent(articleXml, "ArticleTitle"));
		const title = rawTitle ? stripTrailingPeriod(rawTitle) : undefined;
		if (!title) {
			skipped++;
			continue;
		}

		const journalXml = tagContent(articleXml, "Journal") ?? "";
		const journal = plainText(tagContent(journalXml, "Title"))
			?? plainText(tagContent(citationXml, "MedlineTA"))
			?? plainText(tagContent(journalXml, "ISOAbbreviation"));
		const paginationXml = tagContent(articleXml, "Pagination") ?? "";
		const startPage = plainText(tagContent(paginationXml, "StartPage"));
		const endPage = plainText(tagContent(paginationXml, "EndPage"));
		const pages = plainText(tagContent(paginationXml, "MedlinePgn"))
			?? ([startPage, endPage].filter(Boolean).join("–") || undefined);
		const doi = pubmedDoi(articleXml, pubmedDataXml);
		const issn = plainText(tagContent(journalXml, "ISSN")) ?? plainText(tagContent(citationXml, "ISSNLinking"));

		citations.push({
			title,
			authors: pubmedAuthors(articleXml),
			journal,
			...pubmedDate(articleXml, pubmedDataXml),
			volume: plainText(tagContent(journalXml, "Volume")),
			issue: plainText(tagContent(journalXml, "Issue")),
			pages,
			doi_url: doi ? doiUrl(doi) : undefined,
			journal_url: pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : undefined,
			issn,
			abstract: pubmedAbstract(articleXml),
		});
	}

	const missingIds = requestedIds.filter((id) => !foundIds.has(id));
	return { citations, missingIds, skipped };
}

export async function fetchPubmed(fetchProvider: ProviderFetch, ids: string[]) {
	if (!ids.length) throw new Error("Enter at least one PubMed ID (PMID) or PubMed URL.");
	if (ids.length > 50) throw new Error("Import up to 50 PubMed IDs at a time.");
	const url = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(",")}&retmode=xml`;
	let response: Response;
	try {
		response = await fetchProvider(url, {
			headers: { Accept: "application/xml, text/xml" },
			signal: AbortSignal.timeout(15_000),
		});
	} catch {
		throw new Error("PubMed could not be reached. Try again in a moment.");
	}
	if (!response.ok) throw new Error(`PubMed returned an error (${response.status}). Try again in a moment.`);
	return parsePubmedXml(await response.text(), ids);
}

// --- BibTeX import ---

const latexAccents: Record<string, string> = {
	"\\'a": "á", "\\'e": "é", "\\'i": "í", "\\'o": "ó", "\\'u": "ú", "\\'n": "ń", "\\'c": "ć", "\\'s": "ś", "\\'z": "ź",
	"\\'A": "Á", "\\'E": "É", "\\'I": "Í", "\\'O": "Ó", "\\'U": "Ú",
	'\\"a': "ä", '\\"e': "ë", '\\"i': "ï", '\\"o': "ö", '\\"u': "ü",
	'\\"A': "Ä", '\\"E': "Ë", '\\"I': "Ï", '\\"O': "Ö", '\\"U': "Ü",
	"\\`a": "à", "\\`e": "è", "\\`o": "ò", "\\`u": "ù",
	"\\^a": "â", "\\^e": "ê", "\\^i": "î", "\\^o": "ô", "\\^u": "û",
	"\\~a": "ã", "\\~n": "ñ", "\\~o": "õ",
	"\\c{c}": "ç", "\\c{C}": "Ç", "\\o": "ø", "\\O": "Ø", "\\ss": "ß",
};

function cleanBibValue(raw: string): string {
	let text = raw;
	for (const [tex, char] of Object.entries(latexAccents)) {
		text = text.replaceAll(tex, char).replaceAll(tex.replace("\\", "\\{"), char);
	}
	text = text
		.replace(/\\&/g, "&")
		.replace(/\\%/g, "%")
		.replace(/\\_/g, "_")
		.replace(/\\\$/g, "$")
		.replace(/---?/g, "–")
		.replace(/\\(?:textit|textbf|emph|textrm)\{([^{}]*)\}/g, "$1")
		.replace(/[{}]/g, "");
	return text.replace(/\s+/g, " ").trim();
}

function splitTopLevelAuthors(raw: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === "{") depth++;
		else if (raw[i] === "}" && depth > 0) depth--;
		else if (depth === 0 && /^\s+and\s+/i.test(raw.slice(i))) {
			const match = raw.slice(i).match(/^\s+and\s+/i)!;
			parts.push(raw.slice(start, i));
			i += match[0].length - 1;
			start = i + 1;
		}
	}
	parts.push(raw.slice(start));
	return parts
		.map((person) => {
			const trimmed = person.trim();
			// Keep braced institutional names like {World Health Organization} unsplit.
			if (trimmed.startsWith("{") && trimmed.endsWith("}")) return cleanBibValue(trimmed);
			const comma = trimmed.indexOf(",");
			if (comma === -1) return cleanBibValue(trimmed);
			const family = cleanBibValue(trimmed.slice(0, comma));
			const given = cleanBibValue(trimmed.slice(comma + 1));
			return [given, family].filter(Boolean).join(" ");
		})
		.filter(Boolean);
}

function readBalanced(source: string, start: number, open: string, close: string): [string, number] {
	let depth = 1;
	let i = start + 1;
	while (i < source.length && depth > 0) {
		const ch = source[i];
		if (ch === "\\" && i + 1 < source.length) {
			i += 2;
			continue;
		}
		if (ch === open) depth++;
		else if (ch === close) depth--;
		i++;
	}
	return [source.slice(start + 1, Math.max(start + 1, i - 1)), i];
}

function readQuoted(source: string, start: number): [string, number] {
	let depth = 0;
	let i = start + 1;
	while (i < source.length) {
		const ch = source[i];
		if (ch === "\\" && i + 1 < source.length) {
			i += 2;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}" && depth > 0) depth--;
		else if (ch === '"' && depth === 0) break;
		i++;
	}
	return [source.slice(start + 1, i), Math.min(source.length, i + 1)];
}

function readFieldValue(source: string, pos: number, strings: Map<string, string>): [string, number] {
	const chunks: string[] = [];
	let i = pos;
	while (i < source.length) {
		while (i < source.length && /\s/.test(source[i])) i++;
		const ch = source[i];
		if (ch === "{") {
			const [val, next] = readBalanced(source, i, "{", "}");
			chunks.push(val);
			i = next;
		} else if (ch === '"') {
			const [val, next] = readQuoted(source, i);
			chunks.push(val);
			i = next;
		} else {
			const match = source.slice(i).match(/^[^\s,#})]+/);
			if (!match) break;
			const token = match[0];
			chunks.push(strings.get(token.toLowerCase()) ?? token);
			i += token.length;
		}
		while (i < source.length && /\s/.test(source[i])) i++;
		if (source[i] === "#") {
			i++;
			continue;
		}
		break;
	}
	return [chunks.join(""), i];
}

function parseEntryFields(body: string, strings: Map<string, string>): Record<string, string> {
	const fields: Record<string, string> = {};
	let i = 0;
	while (i < body.length) {
		while (i < body.length && /[\s,]/.test(body[i])) i++;
		if (i >= body.length) break;
		const keyMatch = body.slice(i).match(/^([A-Za-z0-9_:-]+)\s*=/);
		if (!keyMatch) break;
		const key = keyMatch[1].toLowerCase();
		i += keyMatch[0].length;
		const [value, next] = readFieldValue(body, i, strings);
		fields[key] = value;
		i = next;
	}
	return fields;
}

function parseBibDate(fields: Record<string, string>) {
	const iso = fields.date ? cleanBibValue(fields.date) : "";
	if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(iso)) return dateFromParts(iso.split("-"));
	const year = cleanBibValue(fields.year ?? "").match(/\b(\d{4})\b/)?.[1];
	const month = parseMonth(fields.month ? cleanBibValue(fields.month) : undefined);
	const day = fields.day ? cleanBibValue(fields.day) : undefined;
	return dateFromParts([year, month, day]);
}

export function parseBibtex(input: string) {
	const strings = new Map<string, string>(
		Object.entries({
			jan: "January", feb: "February", mar: "March", apr: "April",
			may: "May", jun: "June", jul: "July", aug: "August",
			sep: "September", oct: "October", nov: "November", dec: "December",
		}),
	);
	const citations: Citation[] = [];
	let skipped = 0;
	let i = 0;

	while (i < input.length) {
		const at = input.indexOf("@", i);
		if (at === -1) break;
		const typeMatch = input.slice(at + 1).match(/^([A-Za-z]+)\s*([{(])/);
		if (!typeMatch) {
			i = at + 1;
			continue;
		}
		const entryType = typeMatch[1].toLowerCase();
		const openChar = typeMatch[2];
		const closeChar = openChar === "{" ? "}" : ")";
		const openIdx = at + 1 + typeMatch[0].length - 1;
		const [rawBody, next] = readBalanced(input, openIdx, openChar, closeChar);
		i = next;

		if (entryType === "comment" || entryType === "preamble") continue;
		if (entryType === "string") {
			const parsed = parseEntryFields(rawBody, strings);
			for (const [k, v] of Object.entries(parsed)) strings.set(k, v);
			continue;
		}

		// Strip the citation key up to the first comma unless malformed.
		const comma = rawBody.indexOf(",");
		if (comma === -1) {
			skipped++;
			continue;
		}
		const fields = parseEntryFields(rawBody.slice(comma + 1), strings);
		const title = fields.title ? cleanBibValue(fields.title) : "";
		if (!title) {
			skipped++;
			continue;
		}

		const doi = normalizeDoi(fields.doi ? cleanBibValue(fields.doi) : undefined)
			?? normalizeDoi(fields.url ? cleanBibValue(fields.url) : undefined);
		const rawUrl = fields.url ? cleanBibValue(fields.url) : undefined;
		const authors = fields.author
			? splitTopLevelAuthors(fields.author).join(", ")
			: fields.editor ? splitTopLevelAuthors(fields.editor).join(", ") : undefined;
		const journalRaw = fields.journal ?? fields.journaltitle ?? fields.booktitle;

		citations.push({
			title,
			authors: authors || undefined,
			journal: journalRaw ? cleanBibValue(journalRaw) : undefined,
			...parseBibDate(fields),
			volume: fields.volume ? cleanBibValue(fields.volume) || undefined : undefined,
			issue: (fields.number ?? fields.issue) ? cleanBibValue(fields.number ?? fields.issue) || undefined : undefined,
			pages: fields.pages ? cleanBibValue(fields.pages) || undefined : undefined,
			doi_url: doi ? doiUrl(doi) : undefined,
			journal_url: landingPage(rawUrl),
			issn: fields.issn ? cleanBibValue(fields.issn) || undefined : undefined,
			abstract: fields.abstract ? cleanBibValue(fields.abstract) || undefined : undefined,
		});
	}

	return { citations, skipped };
}
