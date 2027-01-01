const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  history: '<path d="M4 12a8 8 0 1 1 2 5M4 7v5h5m3-4v4l3 2"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  edit: '<path d="m5 15 10-10 4 4-10 10-5 1zm8-8 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  settings: '<path d="M4 7h16M4 17h16m-11-3v6m6-16v6"/>',
  admin: '<path d="M12 3 5 6v5c0 4.6 3 7.9 7 10 4-2.1 7-5.4 7-10V6l-7-3Z"/><path d="m9.5 12 1.8 1.8L15 9.8"/>',
  fullscreen: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  arrow: '<path d="m9 6 6 6-6 6"/>',
  logout: '<path d="M10 4H5v16h5m4-4 4-4-4-4m-5 4h9"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  home: '<path d="m4 11 8-7 8 7v9H4zM10 20v-6h4v6"/>',
} as const;

export function svgIcon(path: string, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export function icon(name: keyof typeof paths, size = 20) {
  return svgIcon(paths[name], size);
}
