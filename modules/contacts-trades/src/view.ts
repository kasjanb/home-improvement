import { callLink, categories, fields, websiteLink, type Contact } from './model';

const lengths: Record<keyof typeof fields, number> = {
  name: 120, role: 120, phone: 60, email: 254, address: 500, website: 2048, notes: 4000,
};

export function renderShell(root: HTMLElement) {
  const options = categories.map(category => `<option>${category}</option>`).join('');
  root.innerHTML = `
    <p data-contacts="notice" class="notice" role="status" hidden></p>
    <div data-contacts="status" class="contacts-status" hidden>
      <p data-contacts="status-text" role="status"></p>
      <button type="button" data-contacts="retry" class="secondary" hidden>Retry</button>
    </div>
    <section data-contacts="directory" aria-label="Contact directory" hidden>
      <div class="contacts-toolbar">
        <label>Search contacts<input data-contacts="search" type="search" placeholder="Name, role, number…" maxlength="200"></label>
        <button type="button" data-contacts="add" class="primary">Add contact</button>
        <label>Category<select data-contacts="filter"><option value="">All categories</option>${options}</select></label>
      </div>
      <p data-contacts="summary" class="contacts-summary" role="status"></p>
      <ul data-contacts="results" class="contacts-list"></ul>
    </section>
    <dialog data-contacts="editor" aria-labelledby="contacts-editor-title">
      <h2 id="contacts-editor-title" data-contacts="editor-title"></h2>
      <form data-contacts="form">
        <fieldset data-contacts="fields">
          <label>${fields.name}<input name="name" maxlength="${lengths.name}" required></label>
          <label>Category<select name="category" required><option value="">Choose category</option>${options}</select></label>
          <label>${fields.role}<input name="role" maxlength="${lengths.role}" placeholder="e.g. Plumber, GP or HR"></label>
          <label>${fields.phone}<input name="phone" type="tel" maxlength="${lengths.phone}"></label>
          <label>${fields.email}<input name="email" type="email" maxlength="${lengths.email}"></label>
          <label>${fields.address}<textarea name="address" rows="2" maxlength="${lengths.address}"></textarea></label>
          <label>${fields.website}<input name="website" inputmode="url" autocapitalize="none" maxlength="${lengths.website}" placeholder="example.com"></label>
          <label>${fields.notes}<textarea name="notes" rows="3" maxlength="${lengths.notes}" placeholder="What they did, what it cost, would you hire them again?"></textarea></label>
        </fieldset>
        <p data-contacts="edit-error" class="notice" role="alert" hidden></p>
        <div class="dialog-actions">
          <button type="button" data-contacts="edit-cancel" class="secondary">Cancel</button>
          <button data-contacts="save" class="primary">Save contact</button>
        </div>
      </form>
    </dialog>
    <dialog data-contacts="confirm" aria-labelledby="contacts-confirm-title" aria-describedby="contacts-confirm-text">
      <h2 id="contacts-confirm-title">Remove contact?</h2>
      <p id="contacts-confirm-text" data-contacts="confirm-text"></p>
      <p data-contacts="remove-error" class="notice" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" data-contacts="remove-cancel" class="secondary" autofocus>Cancel</button>
        <button type="button" data-contacts="remove" class="danger">Remove contact</button>
      </div>
    </dialog>`;
}

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string, className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function link(label: string, href: string, external = false) {
  const anchor = text('a', label);
  anchor.href = href;
  if (external) {
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
  }
  return anchor;
}

function action(contact: Contact, label: 'Edit' | 'Remove') {
  const button = text('button', label, 'secondary');
  button.type = 'button';
  button.dataset.id = contact.id;
  button.dataset.action = label;
  button.setAttribute('aria-label', `${label} ${contact.name}`);
  return button;
}

function card(contact: Contact, editable: boolean) {
  const item = text('li', '', 'contacts-card');
  const header = text('div', '', 'contacts-card-header');
  header.append(text('h3', contact.name), text('span', contact.category, 'contacts-tag'));
  item.append(header);
  if (contact.role) item.append(text('p', contact.role, 'contacts-role'));
  const links = text('div', '', 'contacts-links');
  const phone = callLink(contact.phone);
  if (contact.phone) links.append(phone ? link(contact.phone, phone) : text('span', contact.phone));
  if (contact.email) links.append(link(contact.email, `mailto:${encodeURIComponent(contact.email).replace('%40', '@')}`));
  if (contact.address) {
    links.append(link(contact.address, `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(contact.address)}`, true));
  }
  const website = websiteLink(contact.website);
  if (contact.website) links.append(website ? link('Website', website, true) : text('span', contact.website));
  if (links.childElementCount) item.append(links);
  if (contact.notes) item.append(text('p', contact.notes, 'contacts-notes'));
  if (editable) {
    const actions = text('div', '', 'contacts-actions');
    actions.append(action(contact, 'Edit'), action(contact, 'Remove'));
    item.append(actions);
  }
  return item;
}

export function renderResults(root: HTMLElement, contacts: Contact[], editable: boolean) {
  root.replaceChildren(...contacts.map(contact => card(contact, editable)));
}
