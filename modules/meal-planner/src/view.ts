import { limits, maxScanPhotos, ovenTag, tagGroups, type Ingredient, type Recipe, type RecipeDetails, type Tag } from './model';

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text: string, style = 'secondary') {
  const node = element('button', text, style);
  node.type = 'button';
  return node;
}

export function message(node: HTMLElement, text: string) {
  node.textContent = text;
  node.hidden = !text;
}

export function ingredientLabel(ingredient: Ingredient) {
  return [ingredient.quantity, ingredient.name, ingredient.variant].filter(Boolean).join(' · ');
}

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <div class="meal-card" data-meal="gate">
      <p role="status" data-meal="gate-message"></p>
      <button type="button" class="secondary" data-meal="retry" hidden>Retry</button>
    </div>
    <section data-meal="library" hidden>
      <div class="meal-toolbar">
        <h2>Recipe library</h2>
        <div class="meal-toolbar-actions">
          <button type="button" class="secondary" data-meal="scan">Scan a card</button>
          <button type="button" class="primary" data-meal="add">Add recipe</button>
        </div>
      </div>
      <p class="notice" role="status" data-meal="library-status" hidden></p>
      <div class="meal-search" role="search">
        <label>Search recipes<input type="search" data-meal="search" placeholder="Name, ingredient or tag" autocomplete="off" enterkeyhint="search"></label>
        <div data-meal="filters" hidden></div>
      </div>
      <p class="meal-muted" role="status" data-meal="result-count"></p>
      <ul class="meal-library" data-meal="recipes"></ul>
      <button type="button" class="secondary" data-meal="refresh">Refresh recipes</button>
    </section>
    <section data-meal="detail" hidden></section>
    <dialog aria-labelledby="meal-editor-title" data-meal="editor">
      <h2 id="meal-editor-title" data-meal="meal-editor-title"></h2>
      <form data-meal="form">
        <p class="notice" role="status" data-meal="edit-note" hidden></p>
        <fieldset data-meal="fields">
          <label>Recipe title<input name="title" maxlength="${limits.title}" required></label>
          <label>Servings<input name="servings" type="number" inputmode="numeric" min="1" max="${limits.servings}" step="1" required></label>
          <section aria-labelledby="meal-edit-tags" data-meal="tag-section" hidden>
            <h3 id="meal-edit-tags">Tags</h3>
            <div data-meal="tag-picker"></div>
            <label data-meal="oven-field" hidden>Pre-heat temperature (°C, optional)<input name="oven_temperature" type="number" inputmode="numeric" min="${limits.ovenMin}" max="${limits.ovenMax}" step="1"></label>
          </section>
          <section aria-labelledby="meal-edit-ingredients">
            <h3 id="meal-edit-ingredients">Ingredients</h3>
            <div class="meal-edit-rows" data-meal="ingredients"></div>
            <button type="button" class="secondary" data-meal="add-ingredient">Add ingredient</button>
          </section>
          <section aria-labelledby="meal-edit-steps">
            <h3 id="meal-edit-steps">Cooking steps</h3>
            <div class="meal-edit-rows" data-meal="steps"></div>
            <button type="button" class="secondary" data-meal="add-step">Add step</button>
          </section>
        </fieldset>
        <p class="notice" role="alert" data-meal="edit-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="secondary" data-meal="edit-cancel">Cancel</button>
          <button type="submit" class="primary" data-meal="save">Save recipe</button>
        </div>
      </form>
    </dialog>
    <dialog aria-labelledby="meal-delete-title" data-meal="confirmation">
      <h2 id="meal-delete-title">Delete recipe?</h2>
      <p data-meal="delete-description"></p>
      <p class="notice" role="alert" data-meal="delete-error" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-meal="delete-cancel" autofocus>Cancel</button>
        <button type="button" class="danger" data-meal="delete">Delete recipe</button>
      </div>
    </dialog>
    <dialog aria-labelledby="meal-scan-title" data-meal="scan-dialog">
      <h2 id="meal-scan-title">Scan a recipe card</h2>
      <p class="meal-muted">Photograph the front and back of the card (up to ${maxScanPhotos} photos). The photos go to Google Gemini only to read them. Location and other hidden photo details are removed first, and photos aren’t kept.</p>
      <ul class="meal-scan-photos" data-scan="photos"></ul>
      <input type="file" accept="image/*" multiple hidden aria-hidden="true" tabindex="-1" data-meal="scan-file">
      <p class="notice" role="status" data-scan="status" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-scan="cancel">Cancel</button>
        <button type="button" class="secondary" data-scan="add">Choose photos</button>
        <button type="button" class="primary" data-scan="read">Read card</button>
      </div>
    </dialog>`;
}

/** Tag names in list order; retired or unknown tags aren't shown. */
function tagNames(recipe: RecipeDetails, tags: Tag[]) {
  return tags.filter(tag => recipe.tags.includes(tag.slug));
}

/** Inside a button only phrasing content is allowed, so the library uses spans rather than a list. */
function tagChips(recipe: RecipeDetails, tags: Tag[], inline = false) {
  const list = element(inline ? 'span' : 'ul', undefined, 'meal-tags');
  if (!inline) list.setAttribute('aria-label', 'Tags');
  list.append(...tagNames(recipe, tags).map(tag => element(inline ? 'span' : 'li', tag.name, tag.slug === ovenTag ? 'meal-tag meal-oven' : 'meal-tag')));
  return list;
}

export function renderLibrary(list: HTMLElement, recipes: Recipe[], tags: Tag[], open: (id: string) => void, empty = 'No recipes yet. Add one to get started.') {
  if (!recipes.length) {
    list.replaceChildren(element('li', empty, 'meal-card'));
    return;
  }
  list.replaceChildren(...recipes.map(recipe => {
    const row = element('li');
    const link = button(recipe.title, 'secondary meal-recipe');
    const title = element('strong', recipe.title);
    const heading = element('span', undefined, 'meal-recipe-heading');
    heading.append(title, element('span', `Serves ${recipe.servings}`));
    link.replaceChildren(heading);
    if (tagNames(recipe, tags).length) link.append(tagChips(recipe, tags, true));
    link.setAttribute('aria-label', `Open ${recipe.title}`);
    link.onclick = () => open(recipe.id);
    row.append(link);
    return row;
  }));
}

/** Tag filter chips by group; each toggles, and recipes must match all selected tags. */
export function renderFilters(container: HTMLElement, tags: Tag[], selected: Set<string>, change: () => void) {
  container.hidden = !tags.length;
  const details = element('details', undefined, 'meal-filters');
  details.open = container.querySelector('details')?.open ?? selected.size > 0;
  const summary = element('summary', selected.size ? `Filter by tag (${selected.size})` : 'Filter by tag');
  details.append(summary);
  for (const [group, label] of tagGroups) {
    const inGroup = tags.filter(tag => tag.tag_group === group);
    if (!inGroup.length) continue;
    const set = element('fieldset', undefined, 'meal-tag-group');
    set.append(element('legend', label));
    for (const tag of inGroup) {
      const chip = button(tag.name, 'secondary meal-chip');
      chip.setAttribute('aria-pressed', String(selected.has(tag.slug)));
      chip.onclick = () => {
        if (selected.has(tag.slug)) selected.delete(tag.slug);
        else selected.add(tag.slug);
        change();
        container.querySelector<HTMLButtonElement>(`[data-tag="${tag.slug}"]`)?.focus();
      };
      chip.dataset.tag = tag.slug;
      set.append(chip);
    }
    details.append(set);
  }
  if (selected.size) {
    const clear = button('Clear tag filters');
    clear.onclick = () => {
      selected.clear();
      change();
      container.querySelector<HTMLElement>('summary')?.focus();
    };
    details.append(clear);
  }
  container.replaceChildren(details);
}

export function renderDetail(container: HTMLElement, recipe: Recipe, tags: Tag[], actions: {
  back: () => void;
  edit: () => void;
  remove: () => void;
}) {
  const back = button('Back to recipes');
  back.onclick = actions.back;
  const toolbar = element('div', undefined, 'meal-toolbar meal-detail-toolbar');
  toolbar.append(back);
  // Only the household that added a recipe can edit or delete it.
  if (recipe.addedBy === undefined) {
    const edit = button('Edit recipe');
    edit.onclick = actions.edit;
    const remove = button('Delete recipe');
    remove.onclick = actions.remove;
    toolbar.append(edit, remove);
  }
  const title = element('h2', recipe.title);
  title.tabIndex = -1;
  const summary = element('header', undefined, 'meal-card meal-summary');
  summary.append(element('p', `Serves ${recipe.servings}`, 'meal-muted'), title);
  if (recipe.addedBy !== undefined) summary.append(element('p', `Added by ${recipe.addedBy}`, 'meal-muted'));
  if (tagNames(recipe, tags).length) summary.append(tagChips(recipe, tags));

  const ingredients = element('section', undefined, 'meal-card');
  const ingredientsTitle = element('h3', 'Ingredients');
  ingredientsTitle.id = 'meal-ingredients-title';
  ingredients.setAttribute('aria-labelledby', ingredientsTitle.id);
  const choices = recipe.ingredients.map(ingredient => {
    const label = element('label', undefined, 'meal-choice');
    const input = element('input');
    input.type = 'checkbox';
    label.append(input, element('span', ingredientLabel(ingredient)));
    ingredients.append(label);
    return input;
  });
  ingredients.prepend(ingredientsTitle, element('p', 'Tick the ingredients you need, then add them to your shopping list.', 'meal-muted'));
  const add = button('Add to Shopping List Pal', 'primary');
  add.disabled = true;
  const status = element('p', undefined, 'notice meal-transfer-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  ingredients.append(add, status);

  const steps = element('section', undefined, 'meal-card');
  const stepsTitle = element('h3', 'Cooking steps');
  stepsTitle.id = 'meal-steps-title';
  steps.setAttribute('aria-labelledby', stepsTitle.id);
  const list = element('ol', undefined, 'meal-cooking-steps');
  list.append(...recipe.steps.map(step => element('li', step)));
  steps.append(stepsTitle);
  if (recipe.tags.includes(ovenTag)) {
    steps.append(element('p', recipe.oven_temperature ? `Pre-heat the oven to ${recipe.oven_temperature} °C` : 'Pre-heat the oven', 'meal-preheat'));
  }
  steps.append(list);
  container.replaceChildren(toolbar, summary, ingredients, steps);
  return { title, choices, add, status, toolbar };
}

function rowControls(fields: HTMLElement, row: HTMLElement, kind: 'ingredient' | 'step', refresh: () => void) {
  const controls = element('div', undefined, 'meal-row-controls');
  const remove = button('Remove');
  remove.dataset.rowAction = 'remove';
  remove.onclick = () => {
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    refresh();
    (next?.querySelector<HTMLElement>('input, textarea') ?? fields.parentElement?.querySelector('button'))?.focus();
  };
  if (kind === 'step') {
    const up = button('Move up');
    up.dataset.rowAction = 'up';
    up.onclick = () => {
      if (row.previousElementSibling) fields.insertBefore(row, row.previousElementSibling);
      refresh();
      (up.disabled ? down : up).focus();
    };
    const down = button('Move down');
    down.dataset.rowAction = 'down';
    down.onclick = () => {
      if (row.nextElementSibling) fields.insertBefore(row.nextElementSibling, row);
      refresh();
      (down.disabled ? up : down).focus();
    };
    controls.append(up, down);
  }
  controls.append(remove);
  return controls;
}

function makeIngredientField(name: keyof Ingredient, label: string, value: string) {
  const field = element('label', label);
  const input = element('input');
  input.name = name;
  input.maxLength = limits[name];
  input.required = name === 'name';
  input.value = value;
  field.append(input);
  return field;
}

function fit(text: HTMLTextAreaElement) {
  text.style.height = 'auto';
  if (text.scrollHeight) text.style.height = `${text.scrollHeight + 2}px`;
}

export function recipeEditor(form: HTMLFormElement, ingredientRows: HTMLElement, stepRows: HTMLElement, addIngredient: HTMLButtonElement, addStep: HTMLButtonElement) {
  const title = form.querySelector<HTMLInputElement>('[name="title"]')!;
  const servings = form.querySelector<HTMLInputElement>('[name="servings"]')!;
  const oven = form.querySelector<HTMLInputElement>('[name="oven_temperature"]')!;
  const ovenField = form.querySelector<HTMLElement>('[data-meal="oven-field"]')!;
  const tagSection = form.querySelector<HTMLElement>('[data-meal="tag-section"]')!;
  const picker = form.querySelector<HTMLElement>('[data-meal="tag-picker"]')!;

  function drawTags(tags: Tag[], chosen: string[]) {
    tagSection.hidden = !tags.length;
    picker.replaceChildren(...tagGroups.flatMap(([group, label]) => {
      const inGroup = tags.filter(tag => tag.tag_group === group);
      if (!inGroup.length) return [];
      const set = element('fieldset', undefined, 'meal-tag-group');
      set.append(element('legend', label));
      for (const tag of inGroup) {
        const choice = element('label', undefined, 'meal-chip');
        const input = element('input');
        input.type = 'checkbox';
        input.value = tag.slug;
        input.checked = chosen.includes(tag.slug);
        if (tag.slug === ovenTag) input.onchange = () => { ovenField.hidden = !input.checked; };
        choice.append(input, element('span', tag.name));
        set.append(choice);
      }
      return [set];
    }));
    ovenField.hidden = !picker.querySelector<HTMLInputElement>(`input[value="${ovenTag}"]`)?.checked;
  }

  function refresh(fields: HTMLElement, kind: 'ingredient' | 'step', add: HTMLButtonElement) {
    const rows = Array.from(fields.children);
    rows.forEach((row, i) => {
      const label = `${kind} ${i + 1}`;
      row.querySelector('legend')!.textContent = label;
      const remove = row.querySelector<HTMLButtonElement>('[data-row-action="remove"]')!;
      remove.disabled = rows.length === 1;
      remove.setAttribute('aria-label', `Remove ${label}`);
      for (const [action, disabled] of [['up', i === 0], ['down', i === rows.length - 1]] as const) {
        const move = row.querySelector<HTMLButtonElement>(`[data-row-action="${action}"]`);
        if (move) {
          move.disabled = disabled;
          move.setAttribute('aria-label', `Move ${label} ${action}`);
        }
      }
    });
    add.disabled = rows.length >= limits.rows;
  }

  function appendIngredient(value: Ingredient, focus = false) {
    const row = element('fieldset', undefined, 'meal-edit-row');
    const name = makeIngredientField('name', 'Ingredient name', value.name);
    const pair = element('div', undefined, 'meal-ingredient-fields');
    pair.append(makeIngredientField('quantity', 'Quantity', value.quantity), makeIngredientField('variant', 'Variant', value.variant));
    const update = () => refresh(ingredientRows, 'ingredient', addIngredient);
    row.append(element('legend'), name, pair, rowControls(ingredientRows, row, 'ingredient', update));
    ingredientRows.append(row);
    if (focus) {
      update();
      name.querySelector('input')!.focus();
    }
  }

  function appendStep(value: string, focus = false) {
    const row = element('fieldset', undefined, 'meal-edit-row');
    const description = element('label', 'Instructions');
    const text = element('textarea');
    text.maxLength = limits.step;
    text.required = true;
    text.rows = 2;
    text.oninput = () => fit(text);
    text.value = value;
    description.append(text);
    const update = () => refresh(stepRows, 'step', addStep);
    row.append(element('legend'), description, rowControls(stepRows, row, 'step', update));
    stepRows.append(row);
    if (focus) {
      update();
      text.focus();
    }
  }

  const empty = { name: '', quantity: '', variant: '' };
  addIngredient.onclick = () => appendIngredient(empty, true);
  addStep.onclick = () => appendStep('', true);

  return {
    populate(recipe: RecipeDetails | null, tags: Tag[]) {
      title.value = recipe?.title ?? '';
      servings.value = String(recipe?.servings ?? 2);
      oven.value = recipe?.oven_temperature ? String(recipe.oven_temperature) : '';
      drawTags(tags, recipe?.tags ?? []);
      ingredientRows.replaceChildren();
      stepRows.replaceChildren();
      (recipe?.ingredients.length ? recipe.ingredients.slice(0, limits.rows) : [empty]).forEach(value => appendIngredient(value));
      (recipe?.steps.length ? recipe.steps.slice(0, limits.rows) : ['']).forEach(value => appendStep(value));
      refresh(ingredientRows, 'ingredient', addIngredient);
      refresh(stepRows, 'step', addStep);
    },
    /** Grows each step box to show its whole text; call once the editor is visible. */
    fitSteps() {
      stepRows.querySelectorAll('textarea').forEach(fit);
    },
    read(): RecipeDetails {
      const ingredients = Array.from(ingredientRows.children, row => {
        const value = (name: keyof Ingredient) => row.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value.trim();
        return { name: value('name'), quantity: value('quantity'), variant: value('variant') };
      });
      const tags = Array.from(picker.querySelectorAll<HTMLInputElement>('input:checked'), input => input.value);
      return {
        title: title.value.trim(),
        servings: servings.valueAsNumber,
        ingredients,
        steps: Array.from(stepRows.querySelectorAll('textarea'), field => field.value.trim()),
        tags,
        oven_temperature: tags.includes(ovenTag) && oven.value ? oven.valueAsNumber : null,
      };
    },
  };
}
