// Development builds: the titles the TV's Search tab last found, for the search page on a phone or laptop
// (search-page.ts) to show as posters. The screens report them (POST /api/companion); the page asks for them
// (GET /api/companion?after=n), held until newer ones come, as the screens' request for keys is.

/** A title as the page shows it: what a poster and its caption need, and the id that opens it on the TV. */
export interface CompanionTitle {
  id: string;
  kind: string;
  name: string;
  year?: string;
  poster?: string;
}

export interface CompanionResults {
  /** Counts up with each report: the page asks for anything after the last it has. */
  n: number;
  query: string;
  titles: CompanionTitle[];
}

/** The most titles kept from one search, and the longest any of their words may be. */
export const MAX_TITLES = 30;
const MAX_TEXT = 300;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value.slice(0, MAX_TEXT) : undefined);

/** A report from the screens, checked: undefined when it is not one. Titles without an id or name are left out. */
export function parseReport(body: string): { query: string; titles: CompanionTitle[] } | undefined {
  let report: { query?: unknown; titles?: unknown };
  try {
    report = JSON.parse(body) as typeof report;
  } catch {
    return undefined;
  }
  const query = text(report?.query);
  if (query === undefined || !Array.isArray(report.titles)) return undefined;
  const titles: CompanionTitle[] = [];
  for (const raw of report.titles.slice(0, MAX_TITLES) as Array<Record<string, unknown>>) {
    const id = text(raw?.id);
    const name = text(raw?.name);
    if (id === undefined || name === undefined) continue;
    const year = text(raw.year);
    const poster = text(raw.poster);
    titles.push({ id, kind: text(raw.kind) ?? 'movie', name, ...(year ? { year } : {}), ...(poster ? { poster } : {}) });
  }
  return { query, titles };
}

/** The latest results and the pages waiting for newer ones (a phone and a laptop may both be open). */
export function createCompanion(holdMs: number) {
  let latest: CompanionResults = { n: 0, query: '', titles: [] };
  const waiting: Array<{ answer(results: CompanionResults): void; timer: ReturnType<typeof setTimeout> }> = [];

  return {
    report(query: string, titles: CompanionTitle[]): CompanionResults {
      latest = { n: latest.n + 1, query, titles };
      for (const w of waiting.splice(0)) {
        clearTimeout(w.timer);
        w.answer(latest);
      }
      return latest;
    },
    /** Results newer than `after`, at once if there are some; else when they come, or after `hold` ms (as they are). */
    next(after: number, hold: number, answer: (results: CompanionResults) => void): void {
      if (latest.n > after) return answer(latest);
      const w = {
        answer,
        timer: setTimeout(() => {
          waiting.splice(waiting.indexOf(w), 1);
          answer(latest);
        }, Math.max(0, Math.min(hold, holdMs))),
      };
      waiting.push(w);
    },
  };
}
