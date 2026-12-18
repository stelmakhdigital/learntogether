// Shared mock assets: one icon set, fixtures, small helpers.
window.icon = function(name) {
  const p = {
    book: '<path d="M3 5.5c2.2 0 4.4.6 6 2.2v12.3c-1.6-1.6-3.8-2.2-6-2.2V5.5Zm12 0c-2.2 0-4.4.6-6 2.2v12.3c1.6-1.6 3.8-2.2 6-2.2V5.5Z"/>',
    graph: '<circle cx="5" cy="5" r="1.8"/><circle cx="11" cy="7" r="1.8"/><circle cx="8" cy="12" r="1.8"/><path d="M5 5 11 7M5 5 8 12M11 7 8 12"/>',
    clock: '<circle cx="8" cy="8" r="5.2"/><path d="M8 4.8V8l2.4 1.6"/>',
    cards: '<rect x="3" y="5" width="10" height="7" rx="1"/><path d="M5 3h8"/><path d="M3 12h10"/>',
    chain: '<path d="M5 6.5h3a1.8 1.8 0 0 0 0-3.6M11 9.5H8a1.8 1.8 0 0 0 0 3.6"/><path d="M6 8h4"/>',
    gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 2.5v1.8M8 11.7v1.8M2.5 8h1.8M11.7 8h1.8M4.1 4.1l1.3 1.3M10.6 10.6l1.3 1.3M4.1 11.9l1.3-1.3M10.6 5.4l1.3-1.3"/>',
    search: '<circle cx="7" cy="7" r="3.6"/><path d="M9.6 9.6 12.5 12.5"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    chevron: '<path d="M5 6.5 8 9.5l3-3"/>',
    close: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
    check: '<path d="M3.5 8.2l2.6 2.6 4.4-5.2"/>',
    warn: '<path d="M8 2.8 13.2 12H2.8L8 2.8Z"/><path d="M8 6.2v2.4M8 10.2v.1"/>',
    arrow: '<path d="M3 8h10M10 5l3 3-3 3"/>',
    dot: '<circle cx="8" cy="8" r="2.2"/>'
  }[name] || '';
  return '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">' + p + '</svg>';
};
window.fx = window.FIXTURES;
