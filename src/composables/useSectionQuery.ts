import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { parseSection, sectionTarget } from "@/navigation";
import type { ViewName } from "@/navigation";

/**
 * Read the active section from the `?section=` query and write it back on
 * change. Views and their sidebar share one allowed list and fallback, so the
 * two cannot drift to different defaults.
 */
export function useSectionQuery(routeName: ViewName, allowed: readonly string[], fallback: string) {
    const route = useRoute();
    const router = useRouter();
    return computed<string>({
        get() {
            return parseSection(route.query.section, allowed, fallback);
        },
        set(value: string) {
            if (!allowed.includes(value)) {
                return;
            }
            const target = sectionTarget(routeName, value);
            void router.push({
                ...target,
                query: { ...route.query, section: target.query.section },
            });
        },
    });
}
