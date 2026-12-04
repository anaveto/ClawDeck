import { staticClasses } from "@decky/ui";
import { definePlugin, routerHook, toaster } from "@decky/api";

import { gameStarted, gameStopped, getChanges, powerSourceChanged, resumed, sleepBlocks } from "./api";
import { notify } from "./components/notify";
import { powerSourceSwitched } from "./steam";
import { LogoIcon } from "./components/LogoIcon";
import { FullPage, QuickPanel, ROUTE } from "./pages";
import { forgetGamePick } from "./tabs/Game";

declare const SteamClient: any;

export default definePlugin(() => {
  routerHook.addRoute(ROUTE, FullPage, { exact: false });
  // Game lifecycle: apply the per-game profile at start, revert and save what autotune learned at stop.
  const unregisters: (() => void)[] = [];
  try {
    const hook = SteamClient?.GameSessions?.RegisterForAppLifetimeNotifications?.((e: { unAppID: number; bRunning: boolean }) => {
      const appid = String(e.unAppID);
      forgetGamePick();                     // a pick in the Game section holds until a game starts or stops
      if (e.bRunning) {
        gameStarted(appid).then((r: any) => {
          if (r?.failed?.length) toaster.toast({ title: "ClawDeck", body: `Profile applied, but ${r.failed.join(", ")} failed` });
        }).catch(() => { /* backend logs it */ });
      } else {
        gameStopped(appid).then((r: any) => {
          if (r?.learned?.summary) toaster.toast({ title: "ClawDeck autotune", body: r.learned.summary });
        }).catch(() => { /* backend logs it */ });
      }
    });
    if (hook?.unregister) unregisters.push(() => hook.unregister());
  } catch (err) {
    console.warn("ClawDeck: app lifetime hook unavailable", err);
  }

  // Charger plugged / unplugged (eACState 2 = AC, 1 = battery; same API as PowerControl and SimpleDeckyTDP): the
  // running game's profile follows the power source. Steam fires this often, so only real changes reach the backend.
  try {
    let ac: number | undefined;
    const h = SteamClient?.System?.RegisterForBatteryStateChanges?.((e: { eACState: number }) => {
      if (e.eACState === ac) return;
      const first = ac === undefined;
      ac = e.eACState;
      if (!first) powerSourceChanged(ac === 2).catch(() => { /* backend logs it */ }).then(powerSourceSwitched);
    });
    if (h?.unregister) unregisters.push(() => h.unregister());
  } catch (err) {
    console.warn("ClawDeck: battery state hook unavailable", err);
  }

  // Resume from sleep: firmware may reset limits; the backend re-applies the running game.
  try {
    const h = SteamClient?.System?.RegisterForOnResumeFromSuspend?.(() => { resumed().catch(() => { /* logged */ }); });
    if (h?.unregister) unregisters.push(() => h.unregister());
  } catch (err) {
    console.warn("ClawDeck: resume hook unavailable", err);
  }

  // Steam's Sleep (Power menu, idle timer) while a logind block lock holds, such as an OS update's: logind refuses
  // the suspend and Steam stays on a black screen (SteamOS#2619). Instead the Claw stays awake and a toast gives the
  // lock's reason, as for the power button (powerbuttond). Wrapped as armada-control wraps it for low-power downloads.
  try {
    const store = (window as any).SuspendResumeStore;
    const steamSleep = store?.InitiateSleep;
    if (steamSleep) {
      const wrapped = function (this: any, ...args: unknown[]) {
        sleepBlocks().then((why) => {
          if (why?.length) notify(`Sleep is disabled: ${why.join(", ")}`, { title: "Sleep is disabled", body: why.join(", ") });
          else steamSleep.apply(this, args);
        }, () => steamSleep.apply(this, args));
      };
      store.InitiateSleep = wrapped;
      unregisters.push(() => { if (store.InitiateSleep === wrapped) store.InitiateSleep = steamSleep; });
    }
  } catch (err) {
    console.warn("ClawDeck: sleep hook unavailable", err);
  }

  // VRR in Steam's menus: gamescope 3.17+ holds 120 Hz there by itself (adaptive_sync_idle_hold); ClawDeck no longer
  // switches Steam's VRR between menus and games (maintainer, 2026-11-05: menus smooth, "remove VRR only in games")

  // After a system update: say what changed, and whether everything still works (health checks run on the backend).
  getChanges().then((c) => {
    if (!c?.changed?.length) return;
    const what = c.changed.map((x) => `${x.what} ${x.to ?? "removed"}`).join(", ");
    toaster.toast({ title: "ClawDeck: system updated", body: c.failing?.length ? `${what}. Needs a look: ${c.failing.map((f) => f.title).join(", ")} (Fixes)` : `${what}. All checks still pass.` });
  }).catch(() => { /* backend logs it */ });

  return {
    name: "ClawDeck",
    // the plain title bar: everything is in Quick Access's sections now; the full view is under Setup (maintainer,
    // 2026-11-04: "is the cog still needed?")
    titleView: <div className={staticClasses.Title} style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <LogoIcon size={28} /><span>ClawDeck</span></div>,
    content: <QuickPanel />,
    icon: <LogoIcon />,
    onDismount() {
      unregisters.forEach((u) => { try { u(); } catch { /* already gone */ } });
      routerHook.removeRoute(ROUTE);
    },
  };
});
