/** Stable history/document key for one page in one profile. */
export function pageHistoryKey(profile: string, pageId: string): string {
    return `${profile}/${pageId}`;
}

export { nextPageId } from "@shared/pages";
