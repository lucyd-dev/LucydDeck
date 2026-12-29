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

    it("skips a hidden file input before a visible field", async () => {
        const wrapper = mount(Dialog, {
            props: { title: "Import" },
            slots: {
                default:
                    '<input type="file" class="hidden-file" style="display: none" />' +
                    '<input class="visible-field" />',
                footer: "<button>Cancel</button>",
            },
            attachTo: document.body,
        });
        await flushPromises();
        expect(document.activeElement).toBe(document.body.querySelector(".visible-field"));
        wrapper.unmount();
    });

    it("never lands on a hidden input and traps Tab between visible controls", async () => {
        const wrapper = mount(Dialog, {
            props: { title: "Import" },
            slots: {
                default:
                    '<input type="file" class="hidden-file" style="display: none" />' +
                    '<input class="visible-field" />',
                footer: '<button class="cancel">Cancel</button>',
            },
            attachTo: document.body,
        });
        await flushPromises();
        const cancel = document.body.querySelector<HTMLButtonElement>(".cancel");
        expect(document.activeElement).toBe(document.body.querySelector(".visible-field"));
        cancel!.focus();
        cancel!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
        );
        expect(document.activeElement).not.toBe(document.body.querySelector(".hidden-file"));
        expect(document.activeElement).toBe(document.body.querySelector(".ui-dialog__close"));
        wrapper.unmount();
    });

    it("focuses a safe footer action when the only body input is hidden", async () => {
        const wrapper = mount(Dialog, {
            props: { title: "Import" },
            slots: {
                default: '<input type="file" class="hidden-file" style="display: none" />',
                footer: '<button class="cancel">Cancel</button><button>Import</button>',
            },
            attachTo: document.body,
        });
        await flushPromises();
        expect(document.activeElement).toBe(document.body.querySelector(".cancel"));
        wrapper.unmount();
    });

    it("returns focus to the fallback target when the captured trigger was removed", async () => {
        const removedTrigger = document.createElement("button");
        const fallback = document.createElement("button");
        document.body.append(removedTrigger, fallback);
        removedTrigger.focus();
        const wrapper = mount(Dialog, {
            props: { title: "Confirm", returnFocus: fallback },
            slots: {
                default: "<p>Continue?</p>",
                footer: "<button>Cancel</button>",
            },
            attachTo: document.body,
        });
        await flushPromises();
        removedTrigger.remove();
        const panel = document.body.querySelector<HTMLElement>(".ui-dialog__panel");
        panel!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        expect(wrapper.emitted("close")).toHaveLength(1);
        wrapper.unmount();
        expect(document.activeElement).toBe(fallback);
        expect(document.activeElement).not.toBe(document.body);
    });

    it("restores focus to an explicit return target", async () => {
        const trigger = document.createElement("button");
        document.body.appendChild(trigger);
        const wrapper = mount(Dialog, {
            props: { title: "Icons", returnFocus: trigger },
            slots: { default: "<p>Gallery</p>" },
            attachTo: document.body,
        });
        await flushPromises();
        wrapper.unmount();
        expect(document.activeElement).toBe(trigger);
    });
});
