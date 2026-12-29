import log from "electron-log/main";
import { isEntityName, sanitizeEntityName } from "@shared/names";
import type { LibraryScan } from "@shared/deckSnapshot";
import type { DeckInventory } from "@shared/inventory";
import { type DiffPlan, type ProfileRename, emptyDiffPlan } from "@shared/sync";
import type { Crc32 } from "@shared/types";
import { SyncError, SyncErrorCodes } from "./SyncError";

export { SyncError, SyncErrorCodes } from "./SyncError";

export interface PlanSyncOptions {
    /** Profile the user wants active after sync. */
    activeProfile?: string;
}

/** One local profile as the planner sees it: canonical page CRCs. */
interface LocalProfileScan {
    name: string;
    pages: Map<string, Crc32>;
}

/** One deck profile as the planner sees it; `null` for an unreadable hash. */
interface DeviceProfileScan {
    name: string;
    pages: Map<string, Crc32 | null>;
}

interface LocalScan {
    profiles: LocalProfileScan[];
    referencedIcons: Set<string>;
    /** `handle:command` bodies every local CMD step runs. */
    pluginCommands: Set<string>;
}

/**
 * True when every deck page of `device` exists in `local` with the same CRC,
 * which is what a rename leaves behind: the local directory is the deck
 * profile under a new name, possibly with extra pages added since.
 */
function devicePagesCorrespond(device: DeviceProfileScan, local: LocalProfileScan): boolean {
    if (device.pages.size === 0) {
        // No deck page to match: a rename would be a guess. Create plus remove
        // is correct when nothing proves the two profiles are one.
        return false;
    }
    for (const [id, hash] of device.pages) {
        if (hash === null || local.pages.get(id) !== hash) {
            return false;
        }
    }
    return true;
}

interface RenameAssessment {
    rename: ProfileRename | null;
    /** Set when the plan looked like a rename but could not be resolved safely. */
    fallbackReason: string | null;
}

/**
 * Detect a one-to-one rename: exactly one deck-only profile, exactly one
 * library-only profile, their pages correspond, and no other pair on either
 * side corresponds too. Anything else falls back to create plus remove, the
 * behaviour without rename detection.
 */
function detectRename(local: LocalScan, device: readonly DeviceProfileScan[]): RenameAssessment {
    const localNames = new Set(local.profiles.map((profile) => profile.name));
    const deviceByName = new Map(device.map((profile) => [profile.name, profile]));
    const deviceOnly = device.filter((profile) => !localNames.has(profile.name));
    const localOnly = local.profiles.filter((profile) => !deviceByName.has(profile.name));

    const candidates: ProfileRename[] = [];
    for (const from of deviceOnly) {
        for (const to of localOnly) {
            if (devicePagesCorrespond(from, to)) {
                candidates.push({ from: from.name, to: to.name });
            }
        }
    }
    if (candidates.length === 0) {
        return { rename: null, fallbackReason: null };
    }

    if (deviceOnly.length === 1 && localOnly.length === 1 && candidates.length === 1) {
        const [candidate] = candidates;
        const deviceProfile = deviceOnly[0];
        const localProfile = localOnly[0];
        const otherLocal = local.profiles.filter(
            (profile) =>
                profile.name !== candidate.to && devicePagesCorrespond(deviceProfile, profile),
        );
        const otherDevice = device.filter(
            (profile) =>
                profile.name !== candidate.from && devicePagesCorrespond(profile, localProfile),
        );
        if (otherLocal.length === 0 && otherDevice.length === 0) {
            return { rename: candidate, fallbackReason: null };
        }
    }

    const deviceNames = deviceOnly.map((profile) => `"${profile.name}"`).join(", ");
    const localList = localOnly.map((profile) => `"${profile.name}"`).join(", ");
    return {
        rename: null,
        fallbackReason:
            `The pages of ${deviceNames} on the deck also match ${localList} in the library, ` +
            "but not one-to-one; not guessing a rename. The sync creates the local profile " +
            "and removes the deck one instead.",
    };
}

function scanToLocalProfiles(scan: LibraryScan): LocalProfileScan[] {
    return scan.inventory.profiles.map((profile) => {
        const pages = new Map<string, Crc32>();
        for (const page of profile.pages) {
            if (page.hash === undefined) {
                throw new SyncError(
                    `Page ${profile.name}/${page.id}.json could not be read`,
                    SyncErrorCodes.InvalidPage,
                );
            }
            pages.set(page.id, page.hash);
        }
        return { name: profile.name, pages };
    });
}

function deviceToScans(device: DeckInventory): DeviceProfileScan[] {
    return device.profiles.map((profile) => ({
        name: profile.name,
        pages: new Map(profile.pages.map((page) => [page.id, page.hash])),
    }));
}

/**
 * Build the sync plan from the one library scan and the normalized deck
 * inventory. Nothing here reads the device or the library again.
 *
 * A `pageErrors` entry fails planning closed with `SYNC_INVALID_PAGE`; the
 * caller decides whether that becomes an error response or a null plan.
 */
export function planSync(
    scan: LibraryScan,
    deviceInventory: DeckInventory,
    pluginCommands: readonly string[],
    options: PlanSyncOptions = {},
): DiffPlan {
    if (scan.pageErrors.length > 0) {
        throw new SyncError(scan.pageErrors[0].message, SyncErrorCodes.InvalidPage);
    }

    const local: LocalScan = {
        profiles: scanToLocalProfiles(scan),
        referencedIcons: new Set(scan.referencedIcons),
        pluginCommands: new Set(scan.pluginCommands),
    };
    const device = deviceToScans(deviceInventory);

    const plan = emptyDiffPlan();
    const enabledPluginCommands = new Set(pluginCommands);
    for (const command of local.pluginCommands) {
        if (!enabledPluginCommands.has(command)) {
            plan.missingPluginCommands.push(command);
        }
    }
    plan.missingPluginCommands.sort();
    const localNames = new Set(local.profiles.map((profile) => profile.name));
    const deviceByName = new Map(device.map((profile) => [profile.name, profile]));

    const assessment = detectRename(local, device);
    const rename = assessment.rename;
    if (rename !== null) {
        plan.profileRenames.push(rename);
        log.info(`[sync] profile rename detected: "${rename.from}" -> "${rename.to}"`);
    } else if (assessment.fallbackReason !== null) {
        plan.profileRenameFallback = assessment.fallbackReason;
        log.warn(`[sync] ${assessment.fallbackReason}`);
    }

    for (const profile of local.profiles) {
        const isRenameTarget = rename !== null && rename.to === profile.name;
        const comparisonName =
            rename !== null && rename.to === profile.name ? rename.from : profile.name;
        const deviceProfile = deviceByName.get(comparisonName);
        if (!deviceByName.has(profile.name) && !isRenameTarget) {
            plan.profilesToCreate.push(profile.name);
        }

        // A rename target is compared against the deck profile it becomes,
        // so only pages that changed or were added are uploaded; every page
        // it already holds stays where it is.
        const devicePages = deviceProfile?.pages ?? new Map<string, Crc32 | null>();
        for (const [id, localHash] of profile.pages) {
            const deviceHash = devicePages.get(id);
            if (deviceHash === undefined || deviceHash === null || deviceHash !== localHash) {
                plan.pagesToUpload.push({ profile: profile.name, id });
            }
        }
        for (const id of devicePages.keys()) {
            if (!profile.pages.has(id)) {
                plan.pagesToDelete.push({ profile: profile.name, id });
            }
        }
    }

    const localIcons = scan.inventory.icons;
    const localIconNames = new Set(localIcons.map((icon) => icon.name));
    const unusableIcons = new Set(scan.iconErrors.map((icon) => icon.name));
    const deviceIcons = new Map<string, Crc32 | null>(
        deviceInventory.icons.map((icon) => [icon.name, icon.hash]),
    );

    for (const icon of localIcons) {
        if (unusableIcons.has(icon.name)) {
            continue;
        }
        const localHash = icon.hash;
        if (!isEntityName(icon.name) && !deviceIcons.has(icon.name)) {
            // A legacy name is only writable when the deck already has that
            // file (the firmware's overwrite exception). A new one would be
            // rejected, so leave it out instead of aborting the whole sync.
            const sanitized = sanitizeEntityName(icon.name);
            log.warn(
                `[sync] icon "${icon.name}" cannot be created on the deck: not an entity name` +
                    (sanitized === ""
                        ? ""
                        : ` (would sanitize to "${sanitized}"); rename the file to send it`) +
                    "; skipping",
            );
            continue;
        }
        const deviceHash = deviceIcons.get(icon.name);
        if (
            localHash === null ||
            deviceHash === undefined ||
            deviceHash === null ||
            deviceHash !== localHash
        ) {
            plan.iconsToUpload.push({ name: icon.name });
        }
    }

    for (const name of deviceIcons.keys()) {
        if (!localIconNames.has(name)) {
            plan.iconsToDelete.push({ name });
        }
    }

    for (const name of local.referencedIcons) {
        if (!localIconNames.has(name) && !deviceIcons.has(name)) {
            plan.missingIcons.push({ name });
        }
    }

    // Fail closed: an empty library is far more likely to be a broken or
    // unmounted data directory than a user who wants every deck profile
    // gone. Pages and icons keep their existing behaviour.
    const profilesToPrune = device.filter(
        (profile) =>
            !localNames.has(profile.name) && (rename === null || rename.from !== profile.name),
    );
    if (local.profiles.length === 0) {
        if (profilesToPrune.length > 0) {
            log.info(
                `[sync] the library has no profiles; leaving ${profilesToPrune.length} ` +
                    "deck profile(s) in place",
            );
        }
    } else {
        for (const profile of profilesToPrune) {
            plan.profilesToDelete.push(profile.name);
        }
    }

    const requested = options.activeProfile;
    if (
        requested !== undefined &&
        requested !== "" &&
        (localNames.has(requested) || deviceByName.has(requested)) &&
        !plan.profilesToDelete.includes(requested)
    ) {
        plan.setActiveProfile = requested;
    }

    return plan;
}
