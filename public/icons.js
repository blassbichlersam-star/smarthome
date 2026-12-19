(function () {
  const NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs = {}, kids = []) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) el.setAttribute(k, String(v));
    }
    for (const k of kids) el.append(k);
    return el;
  }

  let logoUid = 0;

  function logoSvg(size = 26) {
    const maskId = `sh-logo-m-${++logoUid}`;
    return svgEl(
      "svg",
      {
        class: "brand-mark",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        "aria-hidden": "true",
      },
      [
        svgEl("defs", {}, [
          svgEl(
            "mask",
            { id: maskId, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 24, height: 24 },
            [
              svgEl("rect", { x: 0, y: 0, width: 24, height: 24, fill: "#ffffff" }),
              svgEl("path", {
                d: "M12 5.1L4.7 11.15C4.55 11.27 4.64 11.5 4.83 11.5H6.85V17.15C6.85 17.78 7.37 18.3 8 18.3H16C16.63 18.3 17.15 17.78 17.15 17.15V11.5H19.17C19.36 11.5 19.45 11.27 19.3 11.15L12 5.1Z",
                fill: "#000000",
                stroke: "#000000",
                "stroke-width": 0.45,
                "stroke-linejoin": "round",
              }),
              svgEl("rect", { x: 9.25, y: 11.0, width: 2.2, height: 2.2, rx: 0.45, fill: "#ffffff" }),
              svgEl("rect", { x: 12.55, y: 11.0, width: 2.2, height: 2.2, rx: 0.45, fill: "#7a7a7a" }),
              svgEl("rect", { x: 9.25, y: 14.3, width: 2.2, height: 2.2, rx: 0.45, fill: "#ffffff" }),
              svgEl("rect", { x: 12.55, y: 14.3, width: 2.2, height: 2.2, rx: 0.45, fill: "#ffffff" }),
            ],
          ),
        ]),
        svgEl("rect", {
          x: 1.5,
          y: 1.5,
          width: 21,
          height: 21,
          rx: 5.5,
          fill: "currentColor",
          mask: `url(#${maskId})`,
        }),
      ],
    );
  }

  const PATHS = {
    grip: [
      ["circle", { cx: 9, cy: 6, r: 1.5, fill: "currentColor", stroke: "none" }],
      ["circle", { cx: 15, cy: 6, r: 1.5, fill: "currentColor", stroke: "none" }],
      ["circle", { cx: 9, cy: 12, r: 1.5, fill: "currentColor", stroke: "none" }],
      ["circle", { cx: 15, cy: 12, r: 1.5, fill: "currentColor", stroke: "none" }],
      ["circle", { cx: 9, cy: 18, r: 1.5, fill: "currentColor", stroke: "none" }],
      ["circle", { cx: 15, cy: 18, r: 1.5, fill: "currentColor", stroke: "none" }],
    ],
    sun: [
      ["circle", { cx: 12, cy: 12, r: 4 }],
      ["path", { d: "M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77" }],
    ],
    moon: [
      ["path", { d: "M20.2 14.5A8.5 8.5 0 0 1 9.5 3.8a8.5 8.5 0 1 0 10.7 10.7z" }],
    ],
    check: [
      ["path", { d: "M5 12.5l4.2 4.2L19 7" }],
    ],
    warn: [
      ["path", { d: "M12 3.5L2.8 19.5h18.4L12 3.5z" }],
      ["path", { d: "M12 9.5v4.5" }],
      ["circle", { cx: 12, cy: 16.8, r: 0.9, fill: "currentColor", stroke: "none" }],
    ],
    alert: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M12 7.5v5.5" }],
      ["circle", { cx: 12, cy: 16.5, r: 0.9, fill: "currentColor", stroke: "none" }],
    ],
    info: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["circle", { cx: 12, cy: 8.2, r: 0.85, fill: "currentColor", stroke: "none" }],
      ["path", { d: "M12 11.2v5.3" }],
    ],
    question: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M9.6 9.3a2.6 2.6 0 0 1 4.9.9c0 1.7-2.5 2.1-2.5 3.6" }],
      ["circle", { cx: 12, cy: 16.9, r: 0.9, fill: "currentColor", stroke: "none" }],
    ],
    plus: [
      ["path", { d: "M12 5v14M5 12h14" }],
    ],
    minus: [
      ["path", { d: "M5 12h14" }],
    ],
    chevronUp: [
      ["path", { d: "M6 15l6-6 6 6" }],
    ],
    fit: [
      ["path", { d: "M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" }],
    ],
    up: [
      ["path", { d: "M12 19V5M6 11l6-6 6 6" }],
    ],
    down: [
      ["path", { d: "M12 5v14M6 13l6 6 6-6" }],
    ],
    back: [
      ["path", { d: "M19 12H5M11 6l-6 6 6 6" }],
    ],
    close: [
      ["path", { d: "M6 6l12 12M18 6L6 18" }],
    ],
    sliders: [
      ["path", { d: "M4 7h10M18 7h2M4 17h2M10 17h10" }],
      ["circle", { cx: 16, cy: 7, r: 2 }],
      ["circle", { cx: 8, cy: 17, r: 2 }],
    ],
    bluetooth: [
      ["path", { d: "M7 7l10 10-5 5V2l5 5L7 17" }],
    ],
    cpu: [
      ["rect", { x: 6, y: 6, width: 12, height: 12, rx: 2 }],
      ["rect", { x: 9, y: 9, width: 6, height: 6 }],
      ["path", { d: "M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" }],
    ],
    wifi: [
      ["path", { d: "M5 12.55a11 11 0 0 1 14.08 0" }],
      ["path", { d: "M8.53 16.11a6 6 0 0 1 6.95 0" }],
      ["circle", { cx: 12, cy: 19.5, r: 1, fill: "currentColor", stroke: "none" }],
    ],
    refresh: [
      ["path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }],
      ["path", { d: "M21 3v6h-6" }],
    ],
    keypad: [
      ["rect", { x: 3, y: 4, width: 18, height: 16, rx: 3 }],
      ["rect", { x: 6.5, y: 7.5, width: 3, height: 3, rx: 0.5 }],
      ["rect", { x: 10.5, y: 7.5, width: 3, height: 3, rx: 0.5 }],
      ["rect", { x: 14.5, y: 7.5, width: 3, height: 3, rx: 0.5 }],
      ["rect", { x: 6.5, y: 12.5, width: 3, height: 3, rx: 0.5 }],
      ["rect", { x: 10.5, y: 12.5, width: 3, height: 3, rx: 0.5 }],
      ["circle", { cx: 16, cy: 14, r: 1.7 }],
    ],
    copy: [
      ["rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
      ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }],
    ],
    eye: [
      ["path", { d: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" }],
      ["circle", { cx: 12, cy: 12, r: 3 }],
    ],
    eyeOff: [
      ["path", { d: "M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94M9.9 4.24A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a21.8 21.8 0 0 1-3.16 4.19" }],
      ["path", { d: "M14.12 14.12a3 3 0 1 1-4.24-4.24" }],
      ["path", { d: "M2 2l20 20" }],
    ],
    offline: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M8.5 8.5l7 7M15.5 8.5l-7 7" }],
    ],
    star: [
      ["path", { d: "M12 3.2l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.6l6-.9L12 3.2z" }],
    ],
    starFilled: [
      ["path", { d: "M12 3.2l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.6l6-.9L12 3.2z", fill: "currentColor" }],
    ],
    bolt: [
      ["path", { d: "M13 2L4.5 13.5H12L11 22l8.5-11.5H12L13 2z" }],
    ],
    flame: [
      ["path", { d: "M12 2.5c2.5 3 5 5.5 5 9.5a5 5 0 1 1-10 0c0-2.1 1-4.1 2.2-5.6.4 1.6 1.5 2.4 2.8 2.4-.5-2.1-.6-4.1 0-6.3z" }],
    ],
    play: [
      ["polygon", { points: "6,4 20,12 6,20" }],
    ],
    shield: [
      ["path", { d: "M12 2.5L4.5 5.5v6c0 5 3.3 9.2 7.5 10.5 4.2-1.3 7.5-5.5 7.5-10.5v-6L12 2.5z" }],
    ],
    bell: [
      ["path", { d: "M18 8a6 6 0 1 0-12 0c0 7-3 8.5-3 8.5h18s-3-1.5-3-8.5z" }],
      ["path", { d: "M10.3 20.5a2 2 0 0 0 3.4 0" }],
    ],
    download: [
      ["path", { d: "M12 3v12M7 10l5 5 5-5M4 20h16" }],
    ],
    upload: [
      ["path", { d: "M12 16V4M7 9l5-5 5 5M4 20h16" }],
    ],
    globe: [
      ["circle", { cx: 12, cy: 12, r: 9 }],
      ["path", { d: "M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" }],
    ],
    lock: [
      ["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }],
      ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }],
    ],
    unlock: [
      ["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }],
      ["path", { d: "M8 11V7a4 4 0 0 1 7.6-1.7" }],
    ],
    wind: [
      ["path", { d: "M3 8h11a2.5 2.5 0 1 0-2.5-2.5M3 12h15a2.5 2.5 0 1 1-2.5 2.5M3 16h8a2.5 2.5 0 1 1-2.5 2.5" }],
    ],
    camera: [
      ["rect", { x: 3, y: 6, width: 14, height: 12, rx: 2 }],
      ["path", { d: "M17 10l4-2.5v9L17 14z" }],
    ],
    chart: [
      ["path", { d: "M4 19h16M6 15l4-5 4 3 5-7" }],
    ],
  };

  function svgIcon(name, size = 18, extraClass = "") {
    const items = PATHS[name] || [];
    const svg = svgEl(
      "svg",
      {
        class: "icon" + (extraClass ? " " + extraClass : ""),
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 1.9,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      },
      items.map(([tag, attrs]) => svgEl(tag, attrs)),
    );
    return svg;
  }

  window.SHIcons = { logoSvg, svgIcon };
})();
