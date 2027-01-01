import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { loadRecipes, loadTags, MealError, removeRecipe, saveRecipe } from './backend';
import { limits, matchesSearch, matchesTags, tagConflict, type Recipe, type RecipeDetails, type Tag } from './model';
import { cardScanner } from './scan';
import { transferIngredients } from './shopping';
import { message, recipeEditor, renderDetail, renderFilters, renderLibrary, renderShell } from './view';
import './style.css';

export const pendingOffline = (_user: string) => 0;
export const forgetOffline = (_user: string) => {};

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  const { client } = session;
  root.classList.add('mod-meal-planner');
  renderShell(root);

  const el = <T extends HTMLElement = HTMLElement>(key: string) => root.querySelector<T>(`[data-meal="${key}"]`)!;
  const button = (key: string) => el<HTMLButtonElement>(key);
  const editor = el<HTMLDialogElement>('editor');
  const confirmation = el<HTMLDialogElement>('confirmation');
  const form = el<HTMLFormElement>('form');
  const fields = el<HTMLFieldSetElement>('fields');
  const draft = recipeEditor(form, el('ingredients'), el('steps'), button('add-ingredient'), button('add-step'));
  const scanDialog = el<HTMLDialogElement>('scan-dialog');
  const scanner = cardScanner(scanDialog, el<HTMLInputElement>('scan-file'), {
    client,
    online: () => online() && !!recipes,
    scanned: details => openEditor(null, details),
  });
  let mounted = true;
  let authenticated = session.authenticated;
  let busy = false;
  let revision = 0;
  let recipes: Recipe[] | null = null;
  let tags: Tag[] = [];
  const filters = new Set<string>();
  const search = el<HTMLInputElement>('search');
  let selected: string | null = null;
  let editing: string | null = null;
  let retryTrip: string | null = null;
  const online = () => authenticated && navigator.onLine;

  function gate(text: string, retry = false) {
    recipes = null;
    el('recipes').replaceChildren();
    el('detail').replaceChildren();
    el('library').hidden = true;
    el('detail').hidden = true;
    el('gate').hidden = false;
    message(el('gate-message'), text);
    button('retry').hidden = !retry;
  }

  function render(focus = false) {
    if (!recipes) return;
    el('gate').hidden = true;
    const recipe = recipes.find(row => row.id === selected);
    el('library').hidden = !!recipe;
    const container = el('detail');
    container.hidden = !recipe;
    if (!recipe) {
      container.replaceChildren();
      selected = null;
      drawLibrary();
      if (focus) button('add').focus();
      return;
    }

    const detail = renderDetail(container, recipe, tags, {
      back: () => { selected = null; render(true); },
      edit: () => openEditor(recipe),
      remove: () => {
        el('delete-description').textContent = `Delete ${recipe.title} from the household recipe library?`;
        message(el('delete-error'), '');
        confirmation.showModal();
      },
    });
    connectTransfer(recipe, detail);
    if (focus) detail.title.focus();
  }

  function drawLibrary() {
    if (!recipes) return;
    const live = new Set(tags.map(tag => tag.slug));
    for (const slug of filters) if (!live.has(slug)) filters.delete(slug);
    renderFilters(el('filters'), tags, filters, drawLibrary);
    const query = search.value;
    const shown = recipes.filter(recipe => matchesSearch(recipe, query, tags) && matchesTags(recipe, filters));
    const narrowed = !!query.trim() || filters.size > 0;
    el('result-count').textContent = narrowed && recipes.length ? `${shown.length} of ${recipes.length} recipes` : '';
    renderLibrary(el('recipes'), shown, tags, id => {
      message(el('library-status'), '');
      selected = id;
      retryTrip = null;
      render(true);
    }, narrowed && recipes.length ? 'No recipes match. Try another word or fewer tags.' : undefined);
  }
  search.oninput = drawLibrary;

  function connectTransfer(recipe: Recipe, { choices, add, status, toolbar }: ReturnType<typeof renderDetail>) {
    const navigation = toolbar.querySelectorAll<HTMLButtonElement>('button');
    let closed = false;
    const update = () => { add.disabled = closed || busy || !choices.some(choice => choice.checked); };
    for (const input of choices) input.onchange = update;
    add.onclick = async () => {
      if (busy || closed || !online() || !recipes) return;
      const ingredients = Array.from(recipe.ingredients.entries()).filter(([index]) => choices[index].checked);
      if (!ingredients.length) return;
      busy = true;
      update();
      navigation.forEach(button => { button.disabled = true; });
      choices.forEach(input => { input.disabled = true; });
      message(status, 'Adding ingredients…');
      let added = 0;
      let skipped = 0;
      const count = () => `Added ${added}. Skipped ${skipped} already on the list.`;
      try {
        await transferIngredients(client, ingredients, retryTrip, trip => { retryTrip = trip; }, (index, outcome) => {
          if (outcome === 'added') added++;
          else skipped++;
          choices[index].checked = false;
        }, () => mounted && online());
        if (!mounted || !online()) return;
        retryTrip = null;
        message(status, count());
      } catch (error) {
        if (!mounted) return;
        console.error('Adding recipe ingredients to Shopping List Pal failed', error);
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        closed = code === 'SL001';
        const explanation = closed
          ? 'That shopping list closed. Reopen this recipe to select ingredients for the new list.'
          : code === 'no-active-list'
            ? 'There’s no active shopping list. Open Shopping List Pal, then try again.'
            : code === '42501'
              ? 'An approved household account is required to add ingredients.'
              : 'Couldn’t add all selected ingredients. Check your connection and retry the remaining selection.';
        message(status, added || skipped ? `${count()} ${explanation}` : explanation);
      } finally {
        busy = false;
        if (mounted) {
          navigation.forEach(button => { button.disabled = false; });
          choices.forEach(input => { input.disabled = closed; });
          update();
          if (online() && !recipes) void refresh();
        }
      }
    };
  }

  function controlDialogs() {
    fields.disabled = busy || !online() || !recipes;
    button('save').disabled = fields.disabled;
    button('delete').disabled = busy || !online() || !recipes;
    button('edit-cancel').disabled = busy;
    button('delete-cancel').disabled = busy;
    button('scan').disabled = busy || !online() || !recipes;
    scanner.refresh();
  }

  async function refresh() {
    if (!mounted) return;
    if (!online()) {
      revision++;
      gate('Connect to the internet to view Meal Planner.');
      confirmation.close();
      if (editor.open) {
        fields.hidden = true;
        message(el('edit-error'), 'Reconnect to continue editing your draft.');
      }
      controlDialogs();
      return;
    }
    if (busy) return;
    const request = ++revision;
    gate('Loading recipes…');
    controlDialogs();
    try {
      const [data, list] = await Promise.all([loadRecipes(client), loadTags(client)]);
      if (!mounted || request !== revision) return;
      recipes = data;
      tags = list;
      if (editor.open && fields.hidden) {
        fields.hidden = false;
        message(el('edit-error'), '');
      }
      render();
    } catch (error) {
      if (!mounted || request !== revision) return;
      console.error('Loading Meal Planner failed', error);
      const code = error instanceof MealError ? error.code : undefined;
      if (code === 'unapproved') {
        editor.close();
        gate('An approved Home Hub account is required to view Meal Planner.');
      } else if (code === 'PGRST205' || code === '42P01') {
        gate('Meal Planner isn’t set up yet. Ask the owner to apply the Meal Planner migration.', true);
      } else {
        gate('Couldn’t load recipes. Check your connection and try again.', true);
      }
      if (editor.open) message(el('edit-error'), 'Couldn’t reconnect to the recipe library. Close the editor to retry.');
    } finally {
      if (mounted && request === revision) controlDialogs();
    }
  }

  function openEditor(recipe: Recipe | null, scanned?: RecipeDetails) {
    if (!online() || !recipes || busy) return;
    editing = recipe?.id ?? null;
    el('meal-editor-title').textContent = recipe ? 'Edit recipe' : scanned ? 'Check scanned recipe' : 'Add recipe';
    fields.hidden = false;
    draft.populate(recipe ?? scanned ?? null, tags);
    message(el('edit-note'), scanned
      ? `Read from your photos and not saved yet. Check each line against the card${tags.length ? ' and change the suggested tags if needed' : ''}, then save.`
      : '');
    message(el('edit-error'), '');
    editor.showModal();
    draft.fitSteps();
  }

  async function mutate(errorKey: string, work: () => Promise<void>) {
    busy = true;
    controlDialogs();
    message(el(errorKey), '');
    try {
      await work();
    } catch (error) {
      if (!mounted) return;
      console.error('Updating Meal Planner failed', error);
      const code = error instanceof MealError ? error.code : undefined;
      message(el(errorKey), code === 'missing'
        ? 'This recipe is no longer available. Close this dialog and refresh the recipe library.'
        : code === 'vegetarian' ? 'A vegetarian recipe can’t also have a meat or fish tag.'
          : code === 'tag' ? 'One of the tags is no longer available. Close this dialog and refresh the recipe library.'
            : 'Couldn’t save your change. Check your connection and try again.');
    } finally {
      busy = false;
      if (mounted) {
        controlDialogs();
        if (online() && !recipes) void refresh();
      }
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (!online() || !recipes || busy) return;
    const details = draft.read();
    if (!details.title || details.ingredients.some(row => !row.name) || details.steps.some(step => !step)
      || !Number.isInteger(details.servings) || details.servings < 1 || details.servings > limits.servings) {
      message(el('edit-error'), 'Enter a recipe title, servings, a name for each ingredient and instructions for every step.');
      return;
    }
    if (details.oven_temperature !== null && (!Number.isInteger(details.oven_temperature)
      || details.oven_temperature < limits.ovenMin || details.oven_temperature > limits.ovenMax)) {
      message(el('edit-error'), `Enter a pre-heat temperature between ${limits.ovenMin} and ${limits.ovenMax} °C, or leave it empty.`);
      return;
    }
    if (tagConflict(details.tags, tags)) {
      message(el('edit-error'), 'A vegetarian recipe can’t also have a meat or fish tag.');
      return;
    }
    const id = editing;
    void mutate('edit-error', async () => {
      const saved = await saveRecipe(client, id, details);
      if (!mounted) return;
      editor.close();
      selected = saved.id;
      if (!recipes) return;
      recipes = recipes.filter(row => row.id !== saved.id).concat(saved)
        .sort((a, b) => a.title.localeCompare(b.title, 'en-GB'));
      render(true);
    });
  };
  button('delete').onclick = () => {
    const id = selected;
    if (!id || !online() || !recipes || busy) return;
    void mutate('delete-error', async () => {
      await removeRecipe(client, id);
      if (!mounted) return;
      confirmation.close();
      selected = null;
      message(el('library-status'), 'Recipe deleted.');
      if (!recipes) return;
      recipes = recipes.filter(row => row.id !== id);
      render(true);
    });
  };
  for (const [dialog, cancel] of [[editor, 'edit-cancel'], [confirmation, 'delete-cancel']] as const) {
    button(cancel).onclick = () => dialog.close();
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
  }
  button('add').onclick = () => openEditor(null);
  button('scan').onclick = () => scanner.open();
  button('retry').onclick = button('refresh').onclick = () => void refresh();
  const reconnect = () => void refresh();
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', reconnect);
  void refresh();

  return {
    authenticate() {
      authenticated = true;
      void refresh();
    },
    pending: () => 0,
    unmount() {
      mounted = false;
      scanDialog.close();
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', reconnect);
      root.classList.remove('mod-meal-planner');
      root.replaceChildren();
    },
  };
}
