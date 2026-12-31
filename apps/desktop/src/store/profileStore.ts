import { t } from '@/i18n';
import { reportError } from '@/core/feedback';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { invoke } from '@tauri-apps/api/core';
import { loadProfileDB, closeProfileDB, isProfileDBLoaded, setProfileSetting, executeWriteAtomic } from '@/core/db';
import { eventBus } from '@/core/events';

// ── Types ─────────────────────────────────────────────────────────────────────

export type ProfileMode = 'personal' | 'enterprise';

export interface Profile {
  id: string;   // UUID
  name: string;
  avatar_url?: string;
  color?: string;
  /** Phase S — controls the auth + sync model used by this profile.
   *  Defaults to 'personal' for back-compat with pre-Phase-S profiles. */
  mode?: ProfileMode;
  // ── Per-profile security (ProfileGate) ──────────────────────────────────
  /** PBKDF2-SHA256 hash of the per-profile local PIN/password (hex). */
  localPwHash?: string;
  /** Random salt used when hashing localPwHash (hex, 16 bytes). */
  localPwSalt?: string;
  /** Cached PBKDF2-SHA256 hash of the enterprise login password (hex).
   *  Stored so the user can authenticate offline without the server. */
  enterprisePwHash?: string;
  /** Salt for enterprisePwHash (hex, 16 bytes). */
  enterprisePwSalt?: string;
  /** When true, the ProfileGate always demands the enterprise password to
   *  enter this profile — even if a valid token is already cached. Gives
   *  an extra authentication factor every launch. */
  useEnterprisePwAtLogin?: boolean;
}

interface ProfileState {
  profiles: Profile[];
  activeProfileId: string | null;
  /** True once the user has passed the ProfileGate for this session.
   *  Always false on first load (not persisted). */
  gatePassed: boolean;
  /** The profile the gate has to ask a password for. */
  gateTarget: string | null;
}

interface ProfileActions {
  /** Create a new profile, persist it, and set it as active. */
  createProfile: (name: string, color?: string, mode?: ProfileMode) => Promise<Profile>;
  /** Switch to an existing profile — reloads DBs and workspaces. */
  setActiveProfile: (id: string) => Promise<void>;
  /** The one way to change profiles from the open app. A protected profile is
   *  only loaded after its password, so this closes the current one and shows
   *  the gate. */
  switchProfile: (id: string) => Promise<void>;
  /** Close the open profile and ask for the password of `id`. */
  lockToProfile: (id: string) => Promise<void>;
  /** A local profile with the id of one on the server, without any content. */
  adoptProfile: (remote: { id: string; name: string; color?: string }) => Promise<void>;
  /** Remove a profile that is not open, including its files. */
  removeProfile: (id: string, options?: { backup?: boolean }) => Promise<void>;
  /** Finish deletions that failed because files were in use. */
  purgeDeletedProfiles: () => Promise<void>;
  /** Whether a profile switch is in progress. */
  switching: boolean;
  /** Rename an existing profile. */
  renameProfile: (id: string, name: string) => void;
  /** Update profile fields (name, color, avatar_url, mode). */
  updateProfile: (id: string, data: Partial<Pick<Profile, 'name' | 'color' | 'avatar_url' | 'mode' | 'useEnterprisePwAtLogin'>>) => void;
  // ── ProfileGate actions ───────────────────────────────────────────────────
  /** Mark the ProfileGate as passed for this session. */
  setGatePassed: (v: boolean) => void;
  /** Set or clear the per-profile local password hash. Pass null to remove. */
  setProfileLocalPw: (id: string, pwHash: string | null, pwSalt: string | null) => void;
  /** Set or clear the cached enterprise password hash for offline auth. */
  setProfileEnterprisePwHash: (id: string, hash: string | null, salt: string | null) => void;
}

/** True if opening the profile needs a password. */
export function isProtected(profile: Profile): boolean {
  return profile.mode === 'enterprise' || !!profile.localPwHash;
}

/** Profiles whose files still have to be removed. */
const DELETED_KEY = 'syncrolws-deleted-profiles';

function pendingDeletions(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DELETED_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

// ── Store ─────────────────────────────────────────────────────────────────────

export const useProfileStore = create<ProfileState & ProfileActions>()(
  persist(
    (set, get) => ({
      profiles: [],
      activeProfileId: null,
      gatePassed: false,
      gateTarget: null,
      switching: false,

      createProfile: async (name: string, color?: string, mode: ProfileMode = 'personal'): Promise<Profile> => {
        const id = crypto.randomUUID();

        // Create the physical folder via Tauri command
        await invoke<string>('create_profile_folder', { uuid: id });

        const profile: Profile = { id, name, color: color ?? '#6366f1', mode };
        set((state) => ({
          profiles: [...state.profiles, profile],
          activeProfileId: id,
        }));

        // Reset sync config for the new profile (sync disabled by default).
        const { useSyncStore } = await import('./syncStore');
        useSyncStore.getState().loadProfileConfig(id);

        return profile;
      },

      setActiveProfile: async (id: string) => {
        const exists = get().profiles.some((p) => p.id === id);
        if (!exists) {
          reportError(t('The profile was not found'), new Error(`[profile] cannot switch — profile ${id} not found`));
          return;
        }
        // Only skip if both the ID matches AND the DB is already loaded.
        // On cold starts, activeProfileId persists from localStorage but the
        // DB reference does not — without this check, the guard would fire
        // and skip loadProfileDB, leaving the DB uninitialized.
        if (id === get().activeProfileId && isProfileDBLoaded(id)) return;

        set({ switching: true });

        try {
          // Import workspaceStore lazily to avoid circular dependency
          const { useWorkspaceStore } = await import('./workspaceStore');

          // 1. Load the new profile's database (closes old profile + workspace DBs)
          await loadProfileDB(id);

          // 2. Update active profile in store
          set({ activeProfileId: id });

          // 2b. Swap in this profile's sync configuration.
          const { useSyncStore } = await import('./syncStore');
          useSyncStore.getState().loadProfileConfig(id);

          // 3. Reload workspaces from the new profile DB
          const wsStore = useWorkspaceStore.getState();
          // Reset workspace state before loading
          useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
          await wsStore.loadWorkspaces();

          // Phase U — reconcile shared workspaces from the enterprise server,
          // then load membership cache + view-state. Best-effort: failures
          // (offline, expired token) are swallowed so personal mode keeps
          // working unchanged.
          const profile = get().profiles.find((p) => p.id === id);
          if (profile?.mode === 'enterprise') {
            try {
              // The cached roles first: they also apply while offline.
            await wsStore.loadSharingState();
            await wsStore.reconcileShares();
            } catch { /* best-effort */ }
          } else {
            await wsStore.loadSharingState();
          }

          // 4. Switch to the first non-folder workspace (if any)
          const workspaces = useWorkspaceStore.getState().workspaces;
          const firstReal = workspaces.find((w) => w.icon !== 'folder-group');
          if (firstReal) {
            await wsStore.switchWorkspace(firstReal.id);
          }

          // 5. Emit event so App.tsx can react (reset view, etc.)
          eventBus.emit('profile:switched', { id });

          console.log(`[profile] switched to: ${id}`);
        } catch (err) {
          reportError(t('The profile could not be opened'), err);
          eventBus.emit('notification:show', {
            title: t('Profile switch failed'),
            body: err instanceof Error ? err.message : String(err),
            type: 'error',
          });
        } finally {
          set({ switching: false });
        }
      },

      switchProfile: async (id: string) => {
        const target = get().profiles.find((p) => p.id === id);
        if (!target || (id === get().activeProfileId && isProfileDBLoaded(id))) return;
        if (isProtected(target)) await get().lockToProfile(id);
        else await get().setActiveProfile(id);
      },

      lockToProfile: async (id: string) => {
        set({ gatePassed: false, gateTarget: id });
        eventBus.emit('profile:locked', undefined);
        const { useWorkspaceStore } = await import('./workspaceStore');
        useWorkspaceStore.setState({
          workspaces: [],
          activeWorkspaceId: null,
          workspaceTools: [],
          membership: [],
          workspaceViews: [],
        });
        await closeProfileDB();
      },

      adoptProfile: async ({ id, name, color }) => {
        // Never write a server id into an existing local profile.
        if (get().profiles.some((p) => p.id === id)) return;
        await invoke<string>('create_profile_folder', { uuid: id });
        set((state) => ({
          profiles: [...state.profiles, { id, name, color: color ?? '#6366f1', mode: 'personal' }],
        }));
      },

      removeProfile: async (id, options) => {
        if (id === get().activeProfileId) {
          throw new Error(t('Switch to another profile before deleting this one.'));
        }
        if (options?.backup) {
          const now = new Date();
          await invoke('create_backup', {
            profileId: id,
            name: `before-delete-${now.toISOString().replace(/[:.]/g, '-')}`,
            createdAt: now.toISOString(),
            keep: 0,
          });
        }
        const { useSyncStore } = await import('./syncStore');
        useSyncStore.getState().forgetProfileConfig(id);
        set((state) => ({ profiles: state.profiles.filter((p) => p.id !== id) }));
        localStorage.setItem(DELETED_KEY, JSON.stringify([...pendingDeletions(), id]));
        await get().purgeDeletedProfiles();
      },

      purgeDeletedProfiles: async () => {
        const left: string[] = [];
        for (const id of pendingDeletions()) {
          try {
            await invoke('delete_profile_folder', { uuid: id });
          } catch (err) {
            console.warn('[profile] could not delete files yet:', err);
            left.push(id);
          }
        }
        localStorage.setItem(DELETED_KEY, JSON.stringify(left));
      },

      renameProfile: (id: string, name: string) => {
        // Write-through to the profile SQLite DB so the rename persists across
        // kill-9 restarts, independently of the Zustand/localStorage snapshot.
        if (isProfileDBLoaded(id)) {
          void executeWriteAtomic(async () => {
            await setProfileSetting('profile_display_name', name);
          });
        }
        set((state) => ({
          profiles: state.profiles.map((p) =>
            p.id === id ? { ...p, name } : p,
          ),
        }));
      },

      updateProfile: (id: string, data: Partial<Pick<Profile, 'name' | 'color' | 'avatar_url' | 'mode' | 'useEnterprisePwAtLogin'>>) => {
        // Write display-level attributes to SQLite so they survive kill-9 for
        // the currently active profile (other profiles' DBs are not open).
        if (isProfileDBLoaded(id)) {
          const current = get().profiles.find((p) => p.id === id);
          if (current) {
            const merged = { ...current, ...data };
            void executeWriteAtomic(async () => {
              await setProfileSetting('profile_display_name', merged.name);
              if (merged.color) await setProfileSetting('profile_display_color', merged.color);
              if (merged.mode) await setProfileSetting('profile_mode', merged.mode);
            });
          }
        }
        set((state) => ({
          profiles: state.profiles.map((p) =>
            p.id === id ? { ...p, ...data } : p,
          ),
        }));
      },

      // ── ProfileGate actions ───────────────────────────────────────────────

      setGatePassed: (v: boolean) =>
        set(v ? { gatePassed: true, gateTarget: null } : { gatePassed: false }),

      setProfileLocalPw: (id: string, pwHash: string | null, pwSalt: string | null) => {
        set((state) => ({
          profiles: state.profiles.map((p) =>
            p.id === id
              ? { ...p, localPwHash: pwHash ?? undefined, localPwSalt: pwSalt ?? undefined }
              : p,
          ),
        }));
      },

      setProfileEnterprisePwHash: (id: string, hash: string | null, salt: string | null) => {
        set((state) => ({
          profiles: state.profiles.map((p) =>
            p.id === id
              ? { ...p, enterprisePwHash: hash ?? undefined, enterprisePwSalt: salt ?? undefined }
              : p,
          ),
        }));
      },
    }),
    {
      name: 'syncrolws-profiles',
      storage: createJSONStorage(() => localStorage),
      // Only persist the data, not the action functions
      partialize: (state) => ({
        profiles: state.profiles,
        activeProfileId: state.activeProfileId,
        // gatePassed intentionally excluded — always false on reboot
      }),
    },
  ),
);
