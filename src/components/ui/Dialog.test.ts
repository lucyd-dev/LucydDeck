// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import Dialog from "./Dialog.vue";

describe("Dialog focus", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("focuses the first input in the body before the footer or close control", async () => {
        const wrapper = mount(Dialog, {
            props: { title: "Edit" },
            slots: {
                default: '<input class="first" /><input class="second" />',
                footer: "<button>Cancel</button><button>Save</button>",
            },
            attachTo: document.body,
        });
        await flushPromises();
        expect(document.activeElement).toBe(document.body.querySelector(".first"));
        wrapper.unmount();
    });

    it("focuses a safe footer action instead of the close or destructive button", async () => {
        const wrapper = mount(Dialog, {
            props: { title: "Confirm" },
            slots: {
                default: "<p>Continue?</p>",
                footer: '<button class="cancel">Cancel</button><button class="danger">Delete</button>',
            },
            attachTo: document.body,
        });
        await flushPromises();
        expect(document.activeElement).toBe(document.body.querySelector(".cancel"));
        wrapper.unmount();
    });

    it("returns focus to the triggering element when the dialog closes", async () => {
        const trigger = document.createElement("button");
        document.body.appendChild(trigger);
        trigger.focus();
        const wrapper = mount(Dialog, {
            props: { title: "Confirm" },
            slots: {
                default: "<p>Continue?</p>",
                footer: "<button>Cancel</button>",
            },
            attachTo: document.body,
        });
        await flushPromises();
        const panel = document.body.querySelector<HTMLElement>(".ui-dialog__panel");
        panel!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        expect(wrapper.emitted("close")).toHaveLength(1);
        wrapper.unmount();
        expect(document.activeElement).toBe(trigger);
    });
});
