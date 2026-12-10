// Development builds: a search typed on a laptop (scripts/remote.sh search "…"), passed to the screens
// with the laptop's keys. Shared by the engine (src/service/http/api.ts) and the screens (src/ui/remote/dev-remote.ts).
/**
 * Development builds: not a key, words typed on a laptop for the Search tab (scripts/remote.sh search "…"). The
 * engine queues it with the laptop's keys, with its words in `text`.
 */
export const DEV_SEARCH = 900002;
/** The most of a laptop search kept. */
export const DEV_SEARCH_MAX = 100;
/** Not a key: open this title on the TV, from the titles its Search tab last found (the search page's posters). */
export const DEV_OPEN = 900003;
