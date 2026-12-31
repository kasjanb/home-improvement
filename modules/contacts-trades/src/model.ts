export const categories = ['Trades', 'Health', 'Work', 'Services', 'Other'] as const;
export type Category = typeof categories[number];

export const fields = {
  name: 'Name or company',
  role: 'Role',
  phone: 'Phone',
  email: 'Email',
  address: 'Address',
  website: 'Website',
  notes: 'Notes',
} as const;

export type Details = { category: Category } & Record<keyof typeof fields, string>;
export type Contact = Details & { id: string };

export function isCategory(value: unknown): value is Category {
  return categories.some(category => category === value);
}

export function isContact(value: unknown): value is Contact {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string' ||
      !('category' in value) || !isCategory(value.category)) return false;
  return Object.keys(fields).every(key => key in value && typeof Reflect.get(value, key) === 'string');
}

export function callLink(phone: string) {
  const number = phone.replace(/[\s().-]/g, '');
  return /^\+?\d+$/.test(number) ? `tel:${number}` : null;
}

export function websiteLink(website: string) {
  if (!website || /\s/.test(website)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(website) ? website : `https://${website}`);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export function matchingContacts(contacts: Contact[], search: string, category: string) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return contacts.filter(contact => {
    if (category && category !== contact.category) return false;
    const values = [contact.name, contact.role, contact.category, contact.phone, callLink(contact.phone),
      contact.email, contact.address, contact.website, contact.notes].join(' ').toLocaleLowerCase();
    return terms.every(term => values.includes(term));
  }).sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
}
