export const categories = {
  produce: { label: 'Produce & herbs', icon: 'leaf' },
  chilled: { label: 'Meat & fish', icon: 'fish' },
  other: { label: 'Other aisles', icon: 'box' },
} as const;

export type Category = keyof typeof categories;

export interface ItemDetails {
  name: string;
  quantity: string;
  variant: string;
  category: Category;
}

export interface Item extends ItemDetails {
  id: string;
  trip_id: string;
  checked: boolean;
}

export interface Trip {
  id: string;
  completed_at: string;
  total: number;
  bought: number;
}

export interface Snapshot {
  member: boolean;
  tripId: string | null;
  items: Item[];
  history: Trip[];
}

const produce = /\b(apples?|avocados?|bananas?|basil|berries|blueberries|broccoli|cabbage|carrots?|cauliflower|celery|chill?ies|chives|cilantro|coriander|cucumbers?|dill|eggplants?|garlic|ginger|grapes?|kale|lemons?|lettuce|limes?|mango(es)?|melons?|mint|mushrooms?|onions?|oranges?|parsley|peaches|pears?|peppers?|potato(es)?|raspberries|rosemary|sage|scallions?|spinach|strawberries|thyme|tomato(es)?|zucchinis?)\b/i;
const chilled = /\b(anchovies|bacon|beef|chicken|cod|duck|fish|ground meat|ham|lamb|mince|pork|prawns?|salmon|sausages?|shrimp|steaks?|tilapia|trout|tuna|turkey)\b/i;
const pantry = /\b(canned|tinned|frozen|dried|crackers|chips|jam|juice|sauce|soup|oil|tea|yogurt|pasta)\b/i;

export function suggestCategory(name: string): Category {
  if (pantry.test(name)) return 'other';
  if (chilled.test(name)) return 'chilled';
  return produce.test(name) ? 'produce' : 'other';
}

export function splitDictation(text: string): { name: string; quantity: string } {
  const amounts: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
  const match = /^(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+)$/i.exec(text.trim());
  return match ? { name: match[2], quantity: amounts[match[1].toLowerCase()] ?? match[1] }
    : { name: text.trim(), quantity: '' };
}
