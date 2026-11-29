import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import type { ActiveView, BackendTab } from '../types';
import { setNativeCanExitOnBack } from './widgetBridge';

export type RootView = 'timeline' | 'live' | 'settings' | 'install';

export const ROOT_VIEWS: readonly RootView[] = [
  'timeline',
  'live',
  'settings',
  'install',
];

export function isRootView(view: ActiveView): view is RootView {
  return (
    view === 'timeline' ||
    view === 'live' ||
    view === 'settings' ||
    view === 'install'
  );
}

export interface ViewStackEntry {
  id: string;
  kind: 'view';
  view: ActiveView;
  postId: string | null;
  countdownId: string | null;
  settingsTab?: BackendTab;
  url: string;
}

export interface OverlayStackEntry {
  id: string;
  kind: 'overlay';
  onClose: () => void;
}

export type NavStackEntry = ViewStackEntry | OverlayStackEntry;

export interface DeepLinkPayload {
  view?: string;
  channel?: string;
  postId?: string;
  countdownId?: string;
}

export function buildUrlForView(params: {
  view: ActiveView;
  postId?: string | null;
  countdownId?: string | null;
}): string {
  if (typeof window === 'undefined') return '/#/timeline';
  const pathname = window.location.pathname || '/';
  if (params.postId) {
    return `${pathname}?post=${encodeURIComponent(params.postId)}`;
  }
  if (params.view === 'next') {
    const query = params.countdownId
      ? `?countdown=${encodeURIComponent(params.countdownId)}`
      : '';
    return `${pathname}${query}#/next`;
  }
  const hash = params.view === 'timeline' ? '#/timeline' : `#/${params.view}`;
  return `${pathname}${hash}`;
}

interface BackNavigationContextValue {
  pushView: (entry: Omit<ViewStackEntry, 'id' | 'kind' | 'url'> & { url?: string }) => void;
  replaceCurrentView: (
    patch: Partial<Omit<ViewStackEntry, 'id' | 'kind'>>
  ) => void;
  registerOverlay: (id: string, onClose: () => void) => () => void;
  closeAllOverlays: () => void;
  popTopmost: () => boolean;
  getCurrentTopView: () => ViewStackEntry | null;
  getPreviousView: () => ViewStackEntry | null;
  getStackDepth: () => number;
}

const BackNavigationContext = createContext<BackNavigationContextValue | null>(
  null
);

interface BackNavigationProviderProps {
  initialView: ActiveView;
  initialPostId: string | null;
  initialCountdownId: string | null;
  initialSettingsTab?: BackendTab;
  onRestoreView: (entry: ViewStackEntry) => void;
  children: React.ReactNode;
}

function getTopView(stack: NavStackEntry[]): ViewStackEntry | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    const item = stack[i];
    if (item.kind === 'view') return item;
  }
  return null;
}

export const BackNavigationProvider: React.FC<BackNavigationProviderProps> = ({
  initialView,
  initialPostId,
  initialCountdownId,
  initialSettingsTab,
  onRestoreView,
  children,
}) => {
  const onRestoreViewRef = useRef(onRestoreView);
  onRestoreViewRef.current = onRestoreView;

  const stackRef = useRef<NavStackEntry[] | null>(null);
  if (stackRef.current === null) {
    if (initialPostId) {
      stackRef.current = [
        {
          id: 'root',
          kind: 'view',
          view: 'timeline',
          postId: null,
          countdownId: null,
          url: buildUrlForView({ view: 'timeline' }),
        },
        {
          id: 'init-post',
          kind: 'view',
          view: 'timeline',
          postId: initialPostId,
          countdownId: null,
          url: buildUrlForView({ view: 'timeline', postId: initialPostId }),
        },
      ];
    } else if (initialView === 'next' || initialCountdownId) {
      stackRef.current = [
        {
          id: 'root',
          kind: 'view',
          view: 'timeline',
          postId: null,
          countdownId: null,
          url: buildUrlForView({ view: 'timeline' }),
        },
        {
          id: 'init-next',
          kind: 'view',
          view: 'next',
          postId: null,
          countdownId: initialCountdownId,
          url: buildUrlForView({
            view: 'next',
            countdownId: initialCountdownId,
          }),
        },
      ];
    } else {
      const safeRoot: RootView = isRootView(initialView)
        ? initialView
        : 'timeline';
      stackRef.current = [
        {
          id: 'root',
          kind: 'view',
          view: safeRoot,
          postId: null,
          countdownId: null,
          settingsTab: safeRoot === 'settings' ? initialSettingsTab : undefined,
          url: buildUrlForView({ view: safeRoot }),
        },
      ];
    }
  }

  const historyDepthRef = useRef(
    Math.max(0, (stackRef.current?.length ?? 1) - 1)
  );
  const ignorePopStateCountRef = useRef(0);
  const pendingReplaceUrlAfterIgnoreRef = useRef<string | null>(null);
  const syncScheduledRef = useRef(false);
  const seqRef = useRef(1);

  const syncNativeExitFlag = useCallback(() => {
    const stack = stackRef.current || [];
    const top = stack[stack.length - 1];
    const canExit =
      stack.length <= 1 &&
      Boolean(top && top.kind === 'view' && isRootView(top.view) && !top.postId);
    setNativeCanExitOnBack(canExit);
  }, []);

  const syncHistoryNow = useCallback(() => {
    syncScheduledRef.current = false;
    if (typeof window === 'undefined') return;
    const stack = stackRef.current || [];
    const desiredDepth = Math.max(0, stack.length - 1);
    const currentDepth = historyDepthRef.current;
    const topView = getTopView(stack);
    const currentUrl =
      topView?.url || buildUrlForView({ view: 'timeline' });

    if (desiredDepth > currentDepth) {
      for (let d = currentDepth + 1; d <= desiredDepth; d++) {
        const entryAtD = stack[d];
        const entryUrl =
          entryAtD && entryAtD.kind === 'view' ? entryAtD.url : currentUrl;
        window.history.pushState({ mdNav: true, mdDepth: d }, '', entryUrl);
      }
      historyDepthRef.current = desiredDepth;
      pendingReplaceUrlAfterIgnoreRef.current = null;
    } else if (desiredDepth < currentDepth) {
      const steps = currentDepth - desiredDepth;
      ignorePopStateCountRef.current += 1;
      historyDepthRef.current = desiredDepth;
      pendingReplaceUrlAfterIgnoreRef.current = currentUrl;
      window.history.go(-steps);
    } else {
      window.history.replaceState(
        { mdNav: true, mdDepth: desiredDepth },
        '',
        currentUrl
      );
      pendingReplaceUrlAfterIgnoreRef.current = null;
    }

    syncNativeExitFlag();
  }, [syncNativeExitFlag]);

  const scheduleHistorySync = useCallback(() => {
    syncNativeExitFlag();
    if (syncScheduledRef.current) return;
    syncScheduledRef.current = true;
    queueMicrotask(() => {
      syncHistoryNow();
    });
  }, [syncHistoryNow, syncNativeExitFlag]);

  // Initialize browser history stack on mount so cold-launched deep links
  // have a root Timeline entry underneath them.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stack = stackRef.current || [];
    const rootEntry = stack[0];
    if (rootEntry && rootEntry.kind === 'view') {
      window.history.replaceState(
        { mdNav: true, mdDepth: 0 },
        '',
        rootEntry.url
      );
    }
    for (let i = 1; i < stack.length; i++) {
      const entry = stack[i];
      const url = entry.kind === 'view' ? entry.url : rootEntry?.url || '/';
      window.history.pushState({ mdNav: true, mdDepth: i }, '', url);
    }
    historyDepthRef.current = Math.max(0, stack.length - 1);
    syncNativeExitFlag();
  }, [syncNativeExitFlag]);

  const popEntryFromStack = useCallback(
    (entry: NavStackEntry) => {
      const stack = stackRef.current || [];
      if (entry.kind === 'overlay') {
        entry.onClose();
      } else {
        const prevView = getTopView(stack);
        if (prevView) {
          onRestoreViewRef.current(prevView);
        }
      }
    },
    []
  );

  const popTopmost = useCallback(
    (fromPopState = false): boolean => {
      const stack = stackRef.current || [];
      if (stack.length <= 1) {
        const top = stack[0];
        if (top && top.kind === 'view' && (!isRootView(top.view) || top.postId)) {
          const fallbackRoot: ViewStackEntry = {
            id: 'root',
            kind: 'view',
            view: 'timeline',
            postId: null,
            countdownId: null,
            url: buildUrlForView({ view: 'timeline' }),
          };
          stackRef.current = [fallbackRoot];
          onRestoreViewRef.current(fallbackRoot);
          if (!fromPopState) scheduleHistorySync();
          else syncNativeExitFlag();
          return true;
        }
        syncNativeExitFlag();
        return false;
      }

      const popped = stack.pop()!;
      popEntryFromStack(popped);
      if (!fromPopState) {
        scheduleHistorySync();
      } else {
        syncNativeExitFlag();
      }
      return true;
    },
    [popEntryFromStack, scheduleHistorySync, syncNativeExitFlag]
  );

  const pushView = useCallback(
    (
      entry: Omit<ViewStackEntry, 'id' | 'kind' | 'url'> & { url?: string }
    ) => {
      const stack = stackRef.current || [];
      const top = stack[stack.length - 1];
      const targetUrl =
        entry.url ||
        buildUrlForView({
          view: entry.view,
          postId: entry.postId,
          countdownId: entry.countdownId,
        });

      if (
        top &&
        top.kind === 'view' &&
        top.view === entry.view &&
        top.postId === entry.postId &&
        top.countdownId === entry.countdownId
      ) {
        return;
      }

      const nextEntry: ViewStackEntry = {
        id: `view-${seqRef.current++}`,
        kind: 'view',
        view: entry.view,
        postId: entry.postId ?? null,
        countdownId: entry.countdownId ?? null,
        settingsTab: entry.settingsTab,
        url: targetUrl,
      };
      stack.push(nextEntry);
      scheduleHistorySync();
    },
    [scheduleHistorySync]
  );

  const replaceCurrentView = useCallback(
    (patch: Partial<Omit<ViewStackEntry, 'id' | 'kind'>>) => {
      const stack = stackRef.current || [];
      const topView = getTopView(stack);
      if (!topView) return;
      if (patch.view !== undefined) topView.view = patch.view;
      if (patch.postId !== undefined) topView.postId = patch.postId;
      if (patch.countdownId !== undefined) topView.countdownId = patch.countdownId;
      if (patch.settingsTab !== undefined) topView.settingsTab = patch.settingsTab;
      topView.url =
        patch.url ||
        buildUrlForView({
          view: topView.view,
          postId: topView.postId,
          countdownId: topView.countdownId,
        });
      scheduleHistorySync();
    },
    [scheduleHistorySync]
  );

  const registerOverlay = useCallback(
    (id: string, onClose: () => void) => {
      const stack = stackRef.current || [];
      const existingIdx = stack.findIndex(
        (item) => item.kind === 'overlay' && item.id === id
      );
      if (existingIdx >= 0) {
        (stack[existingIdx] as OverlayStackEntry).onClose = onClose;
      } else {
        stack.push({ id, kind: 'overlay', onClose });
        scheduleHistorySync();
      }

      return () => {
        const currentStack = stackRef.current || [];
        const idx = currentStack.findIndex(
          (item) => item.kind === 'overlay' && item.id === id
        );
        if (idx >= 0) {
          currentStack.splice(idx, 1);
          scheduleHistorySync();
        }
      };
    },
    [scheduleHistorySync]
  );

  const closeAllOverlays = useCallback(() => {
    const stack = stackRef.current || [];
    let removed = false;
    for (let i = stack.length - 1; i >= 0; i--) {
      const item = stack[i];
      if (item.kind === 'overlay') {
        stack.splice(i, 1);
        item.onClose();
        removed = true;
      }
    }
    if (removed) {
      scheduleHistorySync();
    }
  }, [scheduleHistorySync]);

  const getCurrentTopView = useCallback(() => {
    return getTopView(stackRef.current || []);
  }, []);

  const getPreviousView = useCallback(() => {
    const stack = stackRef.current || [];
    let foundTop = false;
    for (let i = stack.length - 1; i >= 0; i--) {
      const item = stack[i];
      if (item.kind === 'view') {
        if (!foundTop) {
          foundTop = true;
        } else {
          return item;
        }
      }
    }
    return null;
  }, []);

  const getStackDepth = useCallback(() => {
    return Math.max(0, (stackRef.current?.length ?? 1) - 1);
  }, []);

  // Wire global native Android back-button hook + browser popstate + Capacitor App backButton (if present)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const win = window as Window & {
      __mdHandleBackButton?: () => boolean;
      Capacitor?: {
        Plugins?: {
          App?: {
            addListener?: (
              event: string,
              cb: (data: { canGoBack?: boolean }) => void
            ) => Promise<{ remove: () => void }> | { remove: () => void };
            exitApp?: () => void;
          };
        };
      };
    };

    win.__mdHandleBackButton = () => {
      return popTopmost(false);
    };

    const onPopState = (e: PopStateEvent) => {
      if (ignorePopStateCountRef.current > 0) {
        ignorePopStateCountRef.current -= 1;
        const pendingUrl = pendingReplaceUrlAfterIgnoreRef.current;
        pendingReplaceUrlAfterIgnoreRef.current = null;
        if (pendingUrl) {
          window.history.replaceState(
            { mdNav: true, mdDepth: historyDepthRef.current },
            '',
            pendingUrl
          );
        }
        return;
      }

      const stack = stackRef.current || [];
      const eventDepth =
        typeof (e.state as { mdDepth?: unknown } | null)?.mdDepth === 'number'
          ? Math.max(0, (e.state as { mdDepth: number }).mdDepth)
          : Math.max(0, historyDepthRef.current - 1);

      historyDepthRef.current = eventDepth;

      while (stack.length - 1 > eventDepth && stack.length > 1) {
        popTopmost(true);
      }
      syncNativeExitFlag();
    };

    window.addEventListener('popstate', onPopState);

    let capListenerHandle: { remove: () => void } | null = null;
    const capApp = win.Capacitor?.Plugins?.App;
    if (capApp?.addListener) {
      Promise.resolve(
        capApp.addListener('backButton', () => {
          const handled = popTopmost(false);
          if (!handled && capApp.exitApp) {
            capApp.exitApp();
          }
        })
      )
        .then((handle) => {
          capListenerHandle = handle || null;
        })
        .catch(() => {});
    }

    return () => {
      if (win.__mdHandleBackButton) {
        delete win.__mdHandleBackButton;
      }
      window.removeEventListener('popstate', onPopState);
      try {
        capListenerHandle?.remove?.();
      } catch {
        // ignore
      }
    };
  }, [popTopmost, syncNativeExitFlag]);

  const value = useMemo<BackNavigationContextValue>(
    () => ({
      pushView,
      replaceCurrentView,
      registerOverlay,
      closeAllOverlays,
      popTopmost: () => popTopmost(false),
      getCurrentTopView,
      getPreviousView,
      getStackDepth,
    }),
    [
      pushView,
      replaceCurrentView,
      registerOverlay,
      closeAllOverlays,
      popTopmost,
      getCurrentTopView,
      getPreviousView,
      getStackDepth,
    ]
  );

  return (
    <BackNavigationContext.Provider value={value}>
      {children}
    </BackNavigationContext.Provider>
  );
};

export function useBackNavigation(): BackNavigationContextValue {
  const ctx = useContext(BackNavigationContext);
  if (!ctx) {
    throw new Error(
      'useBackNavigation must be used within BackNavigationProvider'
    );
  }
  return ctx;
}

/**
 * Registers an open modal, composer, drawer, menu, or nested sub-view onto the
 * shared LIFO navigation stack while `isOpen` is true.
 */
export function useRegisterBackLayer(
  id: string,
  isOpen: boolean,
  onClose: () => void
): void {
  const ctx = useContext(BackNavigationContext);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!ctx || !isOpen) return;
    return ctx.registerOverlay(id, () => onCloseRef.current());
  }, [ctx, id, isOpen]);
}
