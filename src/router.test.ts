// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { installLegacySectionRedirects, routes } from "./router";

describe("router section links", () => {
    it("opens section queries directly and keeps back and forward working", async () => {
        const router = createRouter({ history: createMemoryHistory(), routes });
        installLegacySectionRedirects(router);
        await router.push("/device?section=files");
        await router.isReady();
        expect(router.currentRoute.value.name).toBe("device");
        expect(router.currentRoute.value.query.section).toBe("files");

        await router.push("/settings?section=advanced");
        expect(router.currentRoute.value.name).toBe("settings");
        expect(router.currentRoute.value.query.section).toBe("advanced");

        router.back();
        await vi.waitFor(() =>
            expect(router.currentRoute.value.fullPath).toBe("/device?section=files"),
        );
        router.forward();
        await vi.waitFor(() =>
            expect(router.currentRoute.value.fullPath).toBe("/settings?section=advanced"),
        );
    });

    it("redirects the old Settings firmware link to Device", async () => {
        const router = createRouter({ history: createMemoryHistory(), routes });
        installLegacySectionRedirects(router);
        await router.push("/settings?section=firmware");
        expect(router.currentRoute.value.name).toBe("device");
        expect(router.currentRoute.value.query.section).toBe("firmware");
        expect(router.currentRoute.value.fullPath).toBe("/device?section=firmware");
    });

    it("redirects the old firmware link on a query-only change inside Settings", async () => {
        const router = createRouter({ history: createMemoryHistory(), routes });
        installLegacySectionRedirects(router);
        await router.push("/settings?section=advanced");
        expect(router.currentRoute.value.name).toBe("settings");

        await router.push("/settings?section=firmware");
        expect(router.currentRoute.value.name).toBe("device");
        expect(router.currentRoute.value.query.section).toBe("firmware");
        expect(router.currentRoute.value.fullPath).toBe("/device?section=firmware");
    });
});
