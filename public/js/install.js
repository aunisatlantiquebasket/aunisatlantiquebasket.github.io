// Application installable : enregistre le service worker et propose d'ajouter le site à l'écran d'accueil.
// - Bandeau #install-banner (pied de page) affiché de lui-même sur mobile et tablette ;
//   refusé (croix) : il ne revient pas de lui-même avant 30 jours.
// - Boutons « Installer l'appli » [data-install-open] (menu, pied de page) : toujours disponibles, sauf dans l'appli.
// Android, ordinateur (Chrome, Edge…) : fenêtre d'installation du navigateur ;
// iPhone / iPad : pas d'installation automatique possible, le bandeau explique la manipulation ;
// autres navigateurs : le bandeau indique où trouver « Installer » dans le menu du navigateur.
(() => {
  // Le service worker est toujours placé à côté du manifeste (racine du site, même depuis /apercu/)
  const manifest = document.querySelector('link[rel="manifest"]');
  if ("serviceWorker" in navigator && manifest) {
    navigator.serviceWorker.register(new URL("sw.js", manifest.href)).catch(() => {});
  }

  const banner = document.getElementById("install-banner");
  if (!banner) return;

  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return; // déjà ouvert comme une application : rien à proposer

  const touchDevice = matchMedia("(hover: none) and (pointer: coarse)").matches;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const KEY = "aab-install-refus";
  const DELAY_DAYS = 30;
  const refusedRecently = () => {
    try {
      return Date.now() - Number(localStorage.getItem(KEY) || 0) < DELAY_DAYS * 86_400_000;
    } catch {
      return false;
    }
  };

  const prompt = banner.querySelector("[data-install-prompt]");
  const help = banner.querySelector("[data-install-help]");
  const iosHelp = banner.querySelector("[data-install-ios]");
  const accept = banner.querySelector("[data-install-accept]");
  const hide = () => (banner.hidden = true);
  // Texte du bandeau : « prompt » (bouton Installer), « ios » ou « help » (explications)
  const show = (mode) => {
    prompt.hidden = mode !== "prompt";
    accept.hidden = mode !== "prompt";
    iosHelp.hidden = mode !== "ios";
    help.hidden = mode !== "help";
    banner.hidden = false;
  };

  banner.querySelector("[data-install-dismiss]").addEventListener("click", () => {
    try {
      localStorage.setItem(KEY, String(Date.now()));
    } catch {}
    hide();
  });

  // Le navigateur signale que le site est installable (Android, Chrome et Edge sur ordinateur)
  let deferred;
  const install = async () => {
    if (!deferred) return false;
    hide();
    deferred.prompt();
    const choice = await deferred.userChoice.catch(() => undefined);
    deferred = undefined;
    if (choice && choice.outcome === "accepted") hideButtons();
    return true;
  };
  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event;
    if (touchDevice && !refusedRecently()) setTimeout(() => show("prompt"), 1500); // laisse la page s'afficher
  });
  accept.addEventListener("click", install);

  // Boutons « Installer l'appli » du menu et du pied de page
  const buttons = document.querySelectorAll("[data-install-open]");
  const items = document.querySelectorAll("[data-install-open-item]");
  const hideButtons = () => [...buttons, ...items].forEach((el) => (el.hidden = true));
  [...buttons, ...items].forEach((el) => (el.hidden = false));
  buttons.forEach((button) =>
    button.addEventListener("click", async () => {
      const toggle = document.getElementById("nav-toggle");
      if (toggle) toggle.checked = false; // referme le menu mobile
      if (await install()) return;
      show(ios ? "ios" : "help");
    }),
  );
  addEventListener("appinstalled", () => {
    hide();
    hideButtons();
  });

  // iPhone / iPad : le bandeau explique la manipulation, de lui-même la première fois
  if (ios && touchDevice && !refusedRecently()) setTimeout(() => show("ios"), 1500);
})();
