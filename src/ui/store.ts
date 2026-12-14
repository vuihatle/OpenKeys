import { create } from 'zustand';
import type { Score } from '../core/types';
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from '../core/settings';
import { kvGet, kvSet } from '../core/progress/db';
import type { CloudProfile } from '../core/cloud/auth';
import { syncAllProgress } from '../core/cloud/syncProgress';

export type Screen = 'today' | 'library' | 'practice' | 'course' | 'drills' | 'editor' | 'progress' | 'settings' | 'free' | 'admin';

export interface Toast {
  id: number;
  text: string;
  kind?: 'info' | 'good' | 'warn' | 'bad';
  action?: { label: string; run: () => void };
}

interface AppState {
  screen: Screen;
  settings: Settings;
  settingsLoaded: boolean;
  score: Score | null;
  /** Lesson context for the current practice (to award stars). */
  lessonId: string | null;
  toasts: Toast[];
  audioReady: boolean;
  pianoProgress: number; // 0-1
  calibrationOpen: boolean;
  quickCheckOpen: boolean;
  /** Top navigation revealed while it auto-hides (practice screen with a piece open). */
  navOpen: boolean;
  /** "Practise this" request for the practice screen (loop drill on a range). */
  pendingDrill: { start: number; end: number; tempo: number; reviewId?: string } | null;
  /** Settings the practice screen applies when it opens (lessons, drills). */
  practicePreset: { mode?: import('../core/types').PracticeMode; hands?: import('../core/types').HandSelection; tempo?: number; anyPitch?: boolean; autoStart?: boolean } | null;
  /** Score waiting for the import summary dialog. */
  pendingImport: Score | null;
  cloudProfile: CloudProfile | null;
  cloudSyncing: boolean;
  authModalOpen: boolean;
  go: (s: Screen) => void;
  setScore: (s: Score | null, lessonId?: string | null) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  loadSettings: () => Promise<void>;
  syncNow: () => Promise<void>;
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
  set: (patch: Partial<AppState>) => void;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => ({
  screen: 'today',
  settings: DEFAULT_SETTINGS,
  settingsLoaded: false,
  score: null,
  lessonId: null,
  toasts: [],
  audioReady: false,
  pianoProgress: 0,
  calibrationOpen: false,
  quickCheckOpen: false,
  navOpen: false,
  pendingDrill: null,
  pendingImport: null,
  practicePreset: null,
  cloudProfile: null,
  cloudSyncing: false,
  authModalOpen: false,
  go: (screen) => set({ screen, navOpen: false }),
  setScore: (score, lessonId = null) => set({ score, lessonId }),
  updateSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    void kvSet('settings', settings);
  },
  loadSettings: async () => {
    try {
      const stored = await kvGet<Partial<Settings>>('settings');
      set({ settings: mergeSettings(stored), settingsLoaded: true });
    } catch {
      set({ settingsLoaded: true });
    }
  },
  syncNow: async () => {
    const profile = get().cloudProfile;
    if (!profile || get().cloudSyncing) return;
    set({ cloudSyncing: true });
    try {
      await syncAllProgress(profile.id, profile.username);
      await get().loadSettings();
    } finally {
      set({ cloudSyncing: false });
    }
  },
  toast: (text, kind = 'info', action) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, text, kind, action }] });
    window.setTimeout(() => get().dismissToast(id), action ? 9000 : 5000);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  set: (patch) => set(patch),
}));

export const getSettings = () => useApp.getState().settings;
