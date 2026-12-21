(function () {
  const DICT = {
    de: {
      brand: "Smarthome",
      nav_groups: "Gruppen",
      nav_overview: "Übersicht",
      nav_dashboard: "Dashboard",
      nav_favorites: "Favoriten",
      nav_scenes: "Szenen",
      nav_automations: "Automationen",
      nav_flows: "Flow-Editor",
      nav_energy: "Energie",
      nav_admin_sec: "Administration",
      nav_devices: "Geräte",
      nav_boards: "Platinen-Editor",
      nav_messages: "Nachrichten",
      nav_modules: "Module und Funktionen",
      nav_admin: "Einstellungen",
      admin_sub: "Benutzer, Gruppenrechte, MQTT, Benachrichtigungen, OTA, Befehlsverlauf und Sicherheit",
      theme_dark: "Dunkelmodus",
      theme_light: "Hellmodus",
      offline_banner: "Keine Serververbindung – Offline-Modus aktiv. Befehle werden erst nach Wiederherstellung gesendet.",
      pwa_install: "App installieren",
      pwa_ios_hint: "Zum Installieren in Safari auf „Teilen“ und anschließend auf „Zum Home-Bildschirm“ tippen.",
      all_on: "Alle Ein",
      all_off: "Alle Aus",
      favorites_empty: "Noch keine Favoriten markiert. Tippe auf das Stern-Symbol bei Geräten oder Szenen.",
      scenes_title: "Globale Szenen",
      scenes_sub: "Mehrere Geräte und Bündel mit einem Klick in einen definierten Zustand versetzen",
      scenes_new: "Neue Szene anlegen",
      scenes_activate: "Szene aktivieren",
      automations_title: "Automationen & Zeitpläne",
      automations_sub: "Regeln auf Basis von Sensorgrenzwerten, Ereignissen, Zeitplänen und Sonnenstand",
      solar_title: "Sonnenstand (NOAA)",
      sunrise: "Sonnenaufgang",
      sunset: "Sonnenuntergang",
      energy_title: "Energie & Verbrauch",
      energy_sub: "Aktuelle Leistungsaufnahme und historische Messreihen",
      history_btn: "Verlauf",
      lang_label: "Sprache",
    },
    en: {
      brand: "Smarthome",
      nav_groups: "Groups",
      nav_overview: "Overview",
      nav_dashboard: "Dashboard",
      nav_favorites: "Favorites",
      nav_scenes: "Scenes",
      nav_automations: "Automations",
      nav_flows: "Flow Editor",
      nav_energy: "Energy",
      nav_admin_sec: "Administration",
      nav_devices: "Devices",
      nav_boards: "Board Editor",
      nav_messages: "Messages",
      nav_modules: "Modules & Features",
      nav_admin: "Settings",
      admin_sub: "Users, permissions, MQTT, notifications, OTA, command history, and security",
      theme_dark: "Dark Mode",
      theme_light: "Light Mode",
      offline_banner: "Server unreachable – Offline mode active. Commands require connection recovery.",
      pwa_install: "Install App",
      pwa_ios_hint: "To install on iOS Safari, tap Share and choose Add to Home Screen.",
      all_on: "All On",
      all_off: "All Off",
      favorites_empty: "No favorites yet. Click the star button on widgets or scenes.",
      scenes_title: "Global Scenes",
      scenes_sub: "Apply coordinated states across multiple devices with one click",
      scenes_new: "Create Scene",
      scenes_activate: "Activate Scene",
      automations_title: "Automations & Schedules",
      automations_sub: "Trigger actions from sensor thresholds, device events, schedules, and solar times",
      solar_title: "Solar Times (NOAA)",
      sunrise: "Sunrise",
      sunset: "Sunset",
      energy_title: "Energy & Power",
      energy_sub: "Live power consumption and historical energy measurements",
      history_btn: "History",
      lang_label: "Language",
    },
  };

  let currentLang = "de";
  try {
    const saved = localStorage.getItem("sh_lang");
    if (saved === "de" || saved === "en") currentLang = saved;
  } catch {
    // ignore
  }

  function getLang() {
    return currentLang;
  }

  function setLang(lang) {
    currentLang = lang === "en" ? "en" : "de";
    try {
      localStorage.setItem("sh_lang", currentLang);
    } catch {
      // ignore
    }
    document.documentElement.lang = currentLang;
  }

  function t(key) {
    return DICT[currentLang]?.[key] || DICT.de[key] || key;
  }

  window.SHI18n = { t, getLang, setLang };
})();
