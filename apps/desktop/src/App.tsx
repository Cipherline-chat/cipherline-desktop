import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import { useAuth } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import { AuthScreen } from './components/lazyScreens';
import { EggLayer } from './components/EggLayer';
import { EggProgressHost } from './components/EggProgressHost';
import { FlappyScoresHost } from './components/FlappyScoresHost';
import { AchievementsHost } from './components/AchievementsHost';
import { ProfileNotesHost } from './components/ProfileNotesHost';
import { StoreLoadFailureHost } from './components/StoreLoadFailureHost';
import { HighFiveOverlay } from './components/HighFiveOverlay';
import { CallPersonalizationHost } from './components/CallPersonalizationHost';
import { MomentHost } from './components/moments/MomentHost';
import { MomentClock } from './components/moments/MomentClock';
import { MilestoneWatch } from './components/moments/MilestoneWatch';
import { LevelUpHost } from './components/levelUp/LevelUpHost';
import { A11yRuntime } from './components/a11y/A11yRuntime';
import { useNightDiveRuntime } from './hooks/useNightDive';
import { NightDiveSea } from './components/NightDiveSea';
import { loadDashboard } from './utils/dashboardChunk';
// The Dashboard (the app's biggest module graph) is its own chunk, so the loading screen and the sign-in path paint
// without parsing it. main.tsx starts the import as soon as a saved session is seen, in parallel with the rest of boot.
const Dashboard = lazy(loadDashboard);
import UpgradeRequiredOverlay from './components/UpgradeRequiredOverlay';
import { StorageUnreachableHost } from './components/StorageUnreachableHost';
import { StoreSafetyHost } from './components/StoreSafetyHost';
import LeavingCipherlineHost from './components/LeavingCipherlineDialog';
import { ClientControlGate } from './components/ClientControlGate';
import UpdateRailTile from './components/UpdateRailTile';
import { UpdateProvider } from './contexts/UpdateContext';
import { AppLoadingScreen } from './components/AppLoadingScreen';
import { HydrationGate } from './components/HydrationGate';
import { useHomeSnapshotShowing } from './hooks/useHomeSnapshot';
import { releaseHomeSnapshot } from './utils/homeSnapshot';
import { HydrationProvider, useHydrationCore } from './contexts/HydrationContext';
import { OfflineScreen } from './components/OfflineScreen';
import { BackOnlineHost } from './components/BackOnlineHost';
import { RendererHangBanner } from './components/RendererHangBanner';
import { ReportProblemHost } from './components/diagnostics/ReportProblemHost';
import { BetaDiagnosticsHost } from './components/diagnostics/BetaDiagnosticsHost';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { useOfflineGrace } from './hooks/useOfflineGrace';
import { ClKitGallery } from './components/cl/ClKitGallery';
import { OnboardingHarness } from './components/onboarding/dev/OnboardingHarness';
import { AgeDeclarePromptHarness } from './components/AgeDeclarePromptHarness';
import { useEscape } from './hooks/useEscape';
import {
    clearPendingInvite, getPendingInvite, onPendingInviteChange, setPendingInvite,
} from './utils/signupAttribution';
import { installGpuRestartListener } from './utils/gpuRecovery';
import { useLocale } from './i18n';

function AppInner() {
  const { isAuthenticated, initializing } = useAuth();
  const isOnline = useNetworkStatus();
  // Only the blocking full-screen overlay waits out a 10 s grace so a momentary
  // drop never flashes it; everything else keeps the instant `isOnline` signal.
  const overlayOnline = useOfflineGrace(isOnline);
  const [deepLinkInviteCode, setDeepLinkInviteCode] = useState<string | null>(null);
  // True when the prompt below is a REMEMBERED invite (arrived before/while the
  // account was being created) rather than a link opened by someone already
  // signed in. Only the former gets the "welcome" entrance animation.
  const [inviteIsArrival, setInviteIsArrival] = useState(false);
  const { ready: hydrated } = useHydrationCore();
  const [showKit, setShowKit] = useState(false);
  // Night dive (00:00–04:59 local): keeps <html data-depth="night"> in step with
  // the clock and announces `cipherline:night-dive` (Keys listens). Mounted
  // above the auth split. No setting — it is part of the app.
  useNightDiveRuntime();
  // INSTANT HOME (utils/homeSnapshot.ts): while last session's Home is painted over the boot, the loading screens
  // stay unmounted; a launch that turns out signed out takes the copy straight down.
  const snapshotShowing = useHomeSnapshotShowing();
  useEffect(() => { if (!initializing && !isAuthenticated) releaseHomeSnapshot('signed-out'); }, [initializing, isAuthenticated]);

  // GPU process restart ("graphics driver reset") from main: the live call
  // recovers its video, otherwise main is told there was no call to recover
  // (utils/gpuRecovery.ts). Installed once, signed in or not.
  useEffect(() => installGpuRestartListener(window.electronAPI), []);

  // Fade-in curtain: when the user logs in or registers, briefly overlay
  // the Dashboard with a solid ABYSS curtain that fades out (0.4 s). This
  // gives the "app fades in from dark" effect without wrapping Dashboard in
  // a stacking-context-altering motion.div.
  const [curtain, setCurtain] = useState(false);
  const prevAuth = useRef(initializing ? null : isAuthenticated);
  useEffect(() => {
    // Restoring a saved session at launch is not a sign-in: while initializing, isAuthenticated is still the
    // provider's initial false, and recording it made every launch play the curtain (unseen under the loading
    // screen until instant Home painted over the boot, where it read as a dark veil lifting).
    if (initializing) return;
    if (prevAuth.current === false && isAuthenticated) {
      setCurtain(true);
    }
    prevAuth.current = isAuthenticated;
  }, [isAuthenticated, initializing]);

  // Dev-only UI-kit gallery — Ctrl+Shift+K toggles the brand primitive
  // reference over the app. Not linked from any user-facing surface.
  // Guarded by import.meta.env.DEV so the listener (and the gallery import
  // below) are dead-code-eliminated from production builds, not merely
  // skipped at runtime.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === 'K' || e.key === 'k')) {
        e.preventDefault();
        setShowKit((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Escape closes the gallery through the shared stack, so it doesn't also
  // steal the press from whatever real layer is open underneath it.
  useEscape(() => setShowKit(false), import.meta.env.DEV && showKit);

  // Listen for cipherline://invite/<code> deep links from the Electron main process.
  //
  // Two cases, deliberately different:
  //  - SIGNED IN (the app is up and running): today's behaviour — the join prompt
  //    opens right away.
  //  - NOT signed in (a new person following an invite, or the app still booting
  //    on a cold start): the code is REMEMBERED (encrypted, utils/signupAttribution)
  //    and the prompt appears once the account exists and the app has finished
  //    loading, so it survives the sign-up steps and even an app restart. It is
  //    only ever a prompt — nothing joins until the person clicks Join.
  const sessionLive = useRef(false);
  useEffect(() => { sessionLive.current = isAuthenticated && !initializing; }, [isAuthenticated, initializing]);
  useEffect(() => {
    const onInvite = (code: string) => {
      if (sessionLive.current) {
        setInviteIsArrival(false);
        setDeepLinkInviteCode(code);
      } else {
        setPendingInvite(code);   // malformed codes are refused here
      }
    };
    // Push path: app already running, main process sends the code directly.
    const cleanup = window.electronAPI?.onDeepLinkInvite?.(onInvite);

    // Pull path: handles cold-start race where the protocol URL arrived before
    // this useEffect registered the push listener above.  Main stores the code
    // in pendingDeepLinkCode; we fetch and clear it here on startup.
    window.electronAPI?.getPendingDeepLinkCode?.().then((code: string | null) => {
      if (code) onInvite(code);
    });

    return () => { cleanup?.(); };
  }, []);

  // Surface a remembered invite once the account is signed in AND the app has
  // loaded (so the prompt lands on the finished app, not over the loading
  // screen). Re-checked whenever the remembered code changes.
  const [pendingInviteTick, setPendingInviteTick] = useState(0);
  useEffect(() => onPendingInviteChange(() => setPendingInviteTick(t => t + 1)), []);
  useEffect(() => {
    if (!isAuthenticated || initializing || !hydrated) return;
    const pending = getPendingInvite();
    if (!pending) return;
    // A beat after the loading screen lifts, so the prompt reads as an arrival.
    const t = setTimeout(() => {
      setInviteIsArrival(true);
      setDeepLinkInviteCode(cur => cur ?? pending);
    }, 900);
    return () => clearTimeout(t);
  }, [isAuthenticated, initializing, hydrated, pendingInviteTick]);

  // The prompt was answered (joined or declined): one-shot, forget it.
  // Stable, so the (memoized) Dashboard is not re-rendered by every App render.
  const handleInviteConsumed = useCallback(() => {
    clearPendingInvite();
    setDeepLinkInviteCode(null);
    setInviteIsArrival(false);
  }, []);

  // Dev-only onboarding harness (`?ob-harness=<step>`): the real setup flow
  // with stubbed network calls — see components/onboarding/dev/. Guarded by
  // import.meta.env.DEV so it is dead-code-eliminated from production builds.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('ob-harness')) {
    return <OnboardingHarness />;
  }
  // Dev-only: the under-18 date-of-birth prompt on its own, for window-size screenshots (?age-harness).
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('age-harness')) {
    return <AgeDeclarePromptHarness />;
  }

  // Show a skeleton while the auth context reads localStorage.
  // This eliminates the one-frame flash of the login screen on startup.
  if (initializing) {
    return snapshotShowing ? null : <AppLoadingScreen />;
  }

  return (
    <div className="app-container">
      {import.meta.env.DEV && showKit && <ClKitGallery onClose={() => setShowKit(false)} />}
      {/* Draggable Top Bar for Electron Frameless UI. data-lock-exempt: no
          interactive content, and the window must stay draggable under the
          Screen Lock (utils/lockIsolation.ts leaves it alone). */}
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap) */}
      <div data-lock-exempt style={{ height: '32px', width: '100%', WebkitAppRegion: 'drag', position: 'fixed', top: 0, left: 0, zIndex: 9999 } as any} />

      {isAuthenticated
        ? <Suspense fallback={snapshotShowing ? null : <AppLoadingScreen />}>
            <Dashboard
              initialDeepLinkInviteCode={deepLinkInviteCode}
              deepLinkInviteArrival={inviteIsArrival}
              onDeepLinkConsumed={handleInviteConsumed}
            />
          </Suspense>
        : <AuthScreen />}

      {/* Signed out: the update tile still shows (progress, "Restart to update"), so someone who
          installed the app and comes back to sign up later is not left on an old build. */}
      {!isAuthenticated && (
        <div data-lock-exempt style={{ position: 'fixed', left: 16, bottom: 16, zIndex: 100000 }}>
          <UpdateRailTile inCall={false} />
        </div>
      )}

      {/* Skeleton over the (already mounted, already fetching) Dashboard until
          conversations + friends + servers land. Mounting Dashboard behind it
          is deliberate — it owns those fetches, so replacing it with the
          skeleton would stall the very loads the gate waits for. */}
      {isAuthenticated && <HydrationGate />}

      {/* Global easter eggs (Konami → Keys party). Signed-in app only; renders
          nothing until one fires. See components/EggLayer.tsx. */}
      {isAuthenticated && <EggLayer />}

      {/* Night dive: the deep sea BEHIND the signed-in app from 00:00 to 05:00,
          and the slow descent / ascent when the clock crosses either. Portals a
          z-index:-1 layer into <body>, so it can never cover content; renders
          null by day. See components/NightDiveSea.tsx. */}
      {isAuthenticated && <NightDiveSea />}

      {/* Easter-egg progress → the Egg hunter profile badge: syncs finds to the
          server and toasts a newly earned tier. Renders nothing. */}
      {isAuthenticated && <EggProgressHost />}
      {/* Firewall game: best score kept per account + synced to the leaderboard (utils/flappyBest.ts). */}
      {isAuthenticated && <FlappyScoresHost />}
      {isAuthenticated && <AchievementsHost />}
      {isAuthenticated && <ProfileNotesHost />}
      {/* Says so when this device's stored data failed to load, and offers a reload. Renders nothing itself. */}
      {isAuthenticated && <StoreLoadFailureHost />}
      {isAuthenticated && <HighFiveOverlay />}
      {isAuthenticated && <CallPersonalizationHost />}

      {/* Full-screen moments ("You played yourself." etc.): the one host every
          trigger asks via requestMoment(). See components/moments/MomentHost.tsx. */}
      {isAuthenticated && <MomentHost />}
      {isAuthenticated && <MomentClock />}
      {isAuthenticated && <MilestoneWatch />}
      {/* The full-screen level-up celebration (above moments and toasts). See components/levelUp/LevelUpHost.tsx. */}
      {isAuthenticated && <LevelUpHost />}

      {/* Entry curtain — solid ABYSS that fades out on first login, giving the
          "app fades in from dark" feel without wrapping Dashboard in a new
          stacking context. Pointer-events:none so it never blocks the UI. */}
      {curtain && (
        <div
          key="entry-curtain"
          style={{
            position: 'fixed', inset: 0, zIndex: 200,
            background: 'var(--cl-abyss)', pointerEvents: 'none',
            animation: 'app-curtain-out 0.4s ease-out forwards',
          }}
          onAnimationEnd={() => setCurtain(false)}
        />
      )}

      {/* Offline overlay — blocks the authenticated UI when there's no network.
          Dismissed automatically when connectivity returns; the WebSocket
          reconnects via its own backoff loop and Dashboard re-fetches data. */}
      {isAuthenticated && (
        <OfflineScreen isOnline={overlayOnline} />
      )}

      {/* Main-process-detected renderer hang. Mounted unconditionally (even
          pre-auth) since a hang can happen at any time. */}
      <RendererHangBanner />

      {/* Report a problem (Settings, in-call menu, freeze offer) and the
          boot-time "closed unexpectedly" crash prompt. Signed-in only: a
          report is tied to the account that sends it. */}
      {isAuthenticated && <ReportProblemHost />}

      {/* "Back online": a small toast after two minutes or more offline
          (utils/backOnline.ts). Fed the same raw connectivity signal as the
          offline screen; renders nothing itself. */}
      {isAuthenticated && <BackOnlineHost isOnline={isOnline} />}

      {/* Closed-beta automatic diagnostics: idle unless the server switched
          them on AND the user's toggle is on. Renders the one-time notice and
          the call rating card (utils/betaDiagnostics). */}
      {isAuthenticated && <BetaDiagnosticsHost />}
    </div>
  );
}

const StoreSafety = () => <StoreSafetyHost signedIn={useAuth().isAuthenticated} />;

function App() {
  // The router hands this element over unchanged, so a language switch would stop
  // here: subscribing re-renders everything below (i18n/LocaleRoot.tsx).
  useLocale();
  return (
    <ToastProvider>
      {/* Message text size + the interface-size shortcut pill (Settings → Accessibility). */}
      <A11yRuntime />
      {/* "You're leaving Cipherline": the one confirm every untrusted external
          link goes through (utils/openExternalLink.ts). Mounted for sign-in
          and dashboard alike; with no host mounted, untrusted links refuse. */}
      <LeavingCipherlineHost />
      <UpdateProvider>
        <HydrationProvider>
          <AppInner />
        </HydrationProvider>
        {/* Server-imposed blocking screens, mounted OUTSIDE AppInner so they
            also cover the boot loading screen (AppInner returns early while
            initializing) — sign-in, dashboard and calls alike. Both portal to
            <body> and make the app inert. The update screen renders last, so
            if both apply it is on top: updating is the one thing a user can
            usefully do while the app is shut down. */}
        <ClientControlGate />
        <UpgradeRequiredOverlay />
        {/* The chosen data folder (another drive, a network share) stopped answering. */}
        <StorageUnreachableHost />
        {/* A safe copy of this device's data was put back, or has to be. */}
        <StoreSafety />
      </UpdateProvider>
    </ToastProvider>
  );
}

export default App;
