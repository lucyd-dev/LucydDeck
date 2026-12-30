import { channelMap } from "@shared/ipc";
import type { IpcChannel, RequestFor, ResponseFor } from "@shared/ipc";

type GroupName = keyof typeof channelMap;

type SpecName<S> = S extends { readonly name: infer N extends string } ? N : never;
type SpecArgs<S> = S extends { readonly request: (...args: infer A) => unknown } ? A : never;

type ClientMethod<S> = (...args: SpecArgs<S>) => Promise<ResponseFor<SpecName<S> & IpcChannel>>;

type ClientMethodName<Key extends PropertyKey, S> = S extends {
    readonly clientMethod: infer Method extends PropertyKey;
}
    ? Method
    : Key;

/** Typed client for one channel-map group, derived from its request builders. */
export type IpcClient<G extends GroupName> = {
    [
        M in keyof (typeof channelMap)[G] as ClientMethodName<M, (typeof channelMap)[G][M]>
    ]: ClientMethod<(typeof channelMap)[G][M]>;
};

type Invoke = <C extends IpcChannel>(channel: C, payload: RequestFor<C>) => Promise<ResponseFor<C>>;

function invokeThroughBridge<C extends IpcChannel>(
    channel: C,
    payload: RequestFor<C>,
): Promise<ResponseFor<C>> {
    return window.lucyd.invoke(channel, payload);
}

/**
 * Build a typed client from the shared channel map. Every group method is
 * derived from its channel spec and request builder; `window.lucyd` stays the
 * one bridge surface.
 */
export function createClient<G extends GroupName>(
    group: G,
    invoke: Invoke = invokeThroughBridge,
): IpcClient<G> {
    const specs = channelMap[group] as unknown as Record<
        string,
        {
            name: IpcChannel;
            request: (...args: unknown[]) => unknown;
            clientMethod?: string;
        }
    >;
    const call = invoke as unknown as (channel: string, payload: unknown) => Promise<unknown>;
    const client: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const [key, spec] of Object.entries(specs)) {
        const method = spec.clientMethod ?? key;
        client[method] = (...args: unknown[]) => call(spec.name, spec.request(...args));
    }
    return client as IpcClient<G>;
}

export const storageClient = createClient("storage");

/** One request per entity: the main process owns both sides of the delete. */
export const deleteClient = createClient("delete");

export const usbClient = createClient("usb");

export const settingsClient = createClient("settings");

export const iconsClient = createClient("icons");

/** Execute the plan bundle the current snapshot built, by opaque id. */
export const syncClient = createClient("sync");

/** One pull of everything the Device view knows about the deck and library. */
export const deckClient = createClient("deck");

export const pluginsClient = createClient("plugins");

export const updaterClient = createClient("updater");

export const firmwareClient = createClient("firmware");
