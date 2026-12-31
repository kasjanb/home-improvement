const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: string) => value.replace(/[&<>"']/g, char => escaped[char]);

const postcode = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const street = /^\d+[A-Z]?\s+[A-Z' .-]+\b(street|st|road|rd|avenue|ave|lane|ln|drive|dr|close|way|court|ct|place|pl|crescent|gardens|terrace|grove|square|park|row|mews|walk|hill)\b/i;
const labelled = /^((?:address|addr|location|where)\s*[:-]\s*)(.+)$/i;
// Group 1 keeps the character before a phone number so "+" and digits inside words aren't split.
const token = /(https?:\/\/[^\s<]+|www\.[^\s<]+)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|(^|[^\w+])((?:\+\d|\(0|0)[\d ().-]{7,}\d)/gi;

const iOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function mapUrl(address: string) {
  const query = encodeURIComponent(address);
  return iOS() ? `https://maps.apple.com/?q=${query}` : `https://www.google.com/maps/search/?api=1&query=${query}`;
}

const link = (href: string, text: string, external: boolean) =>
  `<a href="${esc(href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${esc(text)}</a>`;

function linkLine(line: string) {
  let html = '';
  let last = 0;
  let found = false;
  for (const match of line.matchAll(token)) {
    const [whole, url, email, before = '', phone] = match;
    let start = match.index!;
    let text = whole;
    let href: string;
    if (url) {
      text = url.replace(/[.,;:!?)\]]+$/, '');
      href = url.startsWith('www.') ? `https://${text}` : text;
    } else if (email) {
      href = `mailto:${email}`;
    } else {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 9 || digits.length > 15) continue;
      start += before.length;
      text = phone;
      href = `tel:${phone.trim().startsWith('+') ? '+' : ''}${digits}`;
    }
    html += esc(line.slice(last, start)) + link(href, text, !!url);
    last = start + text.length;
    found = true;
  }
  return { html: html + esc(line.slice(last)), found };
}

/** Escapes notes and turns web links, emails, phone numbers and address lines into tappable links. */
export function linkify(notes: string) {
  return notes.split('\n').map(line => {
    const linked = linkLine(line);
    if (linked.found) return linked.html;
    const label = line.match(labelled);
    const [prefix, address] = label ? [label[1], label[2]] : ['', line];
    if (label || postcode.test(line) || street.test(line.trim())) {
      const leading = address.match(/^\s*/)![0];
      return esc(prefix + leading) + link(mapUrl(address.trim()), address.trim(), true);
    }
    return linked.html;
  }).join('\n');
}

export function notesBlock(id: string, notes: string | null | undefined, expanded: Set<string>) {
  if (!notes) return '';
  const long = notes.split('\n').length > 2 || notes.length > 100;
  const open = !long || expanded.has(id);
  const key = esc(id);
  return `<div class="task-notes">
    <p class="notes${open ? '' : ' clamped'}" id="notes-${key}">${linkify(notes)}</p>
    ${long ? `<button type="button" class="notes-more" data-notes="${key}" data-focus="notes-${key}" aria-controls="notes-${key}" aria-expanded="${open}">${open ? 'Show less' : 'Show more'}</button>` : ''}
  </div>`;
}
