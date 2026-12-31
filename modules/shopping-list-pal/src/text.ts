const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: string) => value.replace(/[&<>"']/g, char => escaped[char]);

export const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
